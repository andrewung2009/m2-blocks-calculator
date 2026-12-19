/*
 * M2 Blocks Calculator — screenshot reader (engine v2).
 * Runs Tesseract.js locally from ./vendor. No network, no uploads.
 *
 * Pipeline:
 *   1. grid: vivid mask -> lane runs -> square pitch fit -> 5 columns x N rows
 *      (handles empty columns and cropped boards; falls back to proportions)
 *   2. occupancy: centre vs the gap around the cell; borderline cells are flagged
 *      "uncertain" and sent to OCR instead of being discarded
 *   3. OCR: every tile gets two independent hypotheses (crop/mask/otsu/polarity);
 *      disagreements are re-read with four more legacy hypotheses and two LSTM
 *      hypotheses (second engine, same traineddata)
 *   4. decision: weighted vote per tile using OCR confidence, window validity,
 *      board-scale distance and learned colour->value clusters
 *   5. repair: unresolved tiles are matched against the exact tile names in the
 *      median's neighbourhood (edit distance), which catches arbitrary glyph slips
 *   6. status: green ok / amber check / red fail, with the reason attached
 */
(function (root) {
  'use strict';

  var BASE = new URL('.', location.href).href;
  var legacyPromise = null;
  var lstmPromise = null;
  var progressCb = null;

  function setProgress(fn) { progressCb = fn; }
  function emit(m) { if (progressCb) { try { progressCb(m); } catch (e) {} } }

  /* ------------------------------------------------------------------ */
  /* tesseract workers (legacy + LSTM)                                   */
  /* ------------------------------------------------------------------ */

  function makeWorker(oem) {
    if (typeof Tesseract === 'undefined') {
      return Promise.reject(new Error('Tesseract failed to load (vendor/tesseract.min.js).'));
    }
    return Tesseract.createWorker('eng', oem, {
      workerPath: BASE + 'vendor/worker.min.js',
      corePath: BASE + 'vendor',
      langPath: BASE + 'vendor',
      cacheMethod: 'none',
      logger: emit
    }).then(function (w) {
      return w.setParameters({
        tessedit_pageseg_mode: '7',
        tessedit_char_whitelist: '0123456789KMBTQabcdefghijklmnopqrstuvwxyz',
        preserve_interword_spaces: '0'
      }).then(function () { return w; });
    });
  }

  function getWorker() {
    if (!legacyPromise) {
      legacyPromise = makeWorker(0).catch(function (e) { legacyPromise = null; throw e; });
    }
    return legacyPromise;
  }

  function getLstmWorker() {
    if (!lstmPromise) {
      lstmPromise = makeWorker(1).catch(function (e) { lstmPromise = null; throw e; });
    }
    return lstmPromise;
  }

  function dispose() {
    if (legacyPromise) {
      legacyPromise.then(function (w) { return w.terminate(); }).catch(function () {});
      legacyPromise = null;
    }
    if (lstmPromise) {
      lstmPromise.then(function (w) { return w.terminate(); }).catch(function () {});
      lstmPromise = null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* image helpers                                                       */
  /* ------------------------------------------------------------------ */

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image.')); };
      img.src = url;
    });
  }

  function canvasFromImage(img, maxWidth) {
    var scale = Math.min(1, (maxWidth || 1800) / img.naturalWidth);
    var c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  function ctx2d(canvas) {
    return canvas.getContext('2d', { willReadFrequently: true });
  }

  /* ------------------------------------------------------------------ */
  /* grid detection                                                      */
  /* ------------------------------------------------------------------ */

  function runsAbove(values, threshold) {
    var out = [], start = null, sum = 0;
    for (var i = 0; i < values.length; i++) {
      if (values[i] > threshold) {
        if (start === null) { start = i; sum = 0; }
        sum += values[i];
      } else if (start !== null) {
        out.push({ start: start, end: i - 1, area: sum });
        start = null;
      }
    }
    if (start !== null) out.push({ start: start, end: values.length - 1, area: sum });
    return out;
  }

  function medianOf(list) {
    var s = list.slice().sort(function (a, b) { return a - b; });
    if (!s.length) return 0;
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /**
   * Find the board: 5 equal columns of square cells, stacked from the top.
   * The 5-column fit tolerates empty columns: the pitch comes from the tiles
   * themselves (row spacing / tile width), then the origin is fitted so every
   * detected tile lands on an integer column.
   */
  function detectGrid(canvas) {
    var w = canvas.width, h = canvas.height;
    var data = ctx2d(canvas).getImageData(0, 0, w, h).data;

    var tall = (h / w) > 1.6; // full phone screenshot vs a cropped board
    var y0 = Math.floor(h * (tall ? 0.09 : 0.02));
    var y1 = Math.floor(h * (tall ? 0.74 : 0.98));
    var mh = y1 - y0;

    // vivid + bright mask
    var mask = new Uint8Array(w * mh);
    for (var y = 0; y < mh; y++) {
      var rowOff = (y + y0) * w * 4;
      for (var x = 0; x < w; x++) {
        var i = rowOff + x * 4;
        var r = data[i], g = data[i + 1], b = data[i + 2];
        var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        if (mx - mn > 60 && mx > 140) mask[y * w + x] = 1;
      }
    }

    var colCount = new Float64Array(w);
    for (x = 0; x < w; x++) {
      var s = 0;
      for (y = 0; y < mh; y++) s += mask[y * w + x];
      colCount[x] = s;
    }
    var colRuns = runsAbove(colCount, mh * 0.012).filter(function (r2) {
      var rw = r2.end - r2.start + 1;
      return rw >= w * 0.08 && rw <= w * 0.32;
    });

    var fallback = function () {
      var pitch = w * 0.9514 / 5;
      return {
        x: Math.round(w * 0.0158), y: Math.round(h * 0.1083),
        w: Math.round(w * 0.9674), h: Math.round(h * 0.609),
        cols: 5, rows: 7, pitch: pitch, detected: false
      };
    };
    if (!colRuns.length) return fallback();

    // row runs over the span of the column runs
    var xL = colRuns[0].start, xR = colRuns[0].end;
    colRuns.forEach(function (r2) { if (r2.start < xL) xL = r2.start; if (r2.end > xR) xR = r2.end; });
    var rowCount = new Float64Array(mh);
    for (y = 0; y < mh; y++) {
      var s2 = 0;
      for (x = xL; x <= xR; x++) s2 += mask[y * w + x];
      rowCount[y] = s2;
    }
    var rowRuns = runsAbove(rowCount, Math.max(2, (xR - xL) * 0.02)).filter(function (r2) {
      return (r2.end - r2.start + 1) >= w * 0.05;
    });
    if (!rowRuns.length) return fallback();

    var tileW = medianOf(colRuns.map(function (r2) { return r2.end - r2.start + 1; }));
    var tileH = medianOf(rowRuns.map(function (r2) { return r2.end - r2.start + 1; }));

    // square pitch: tile size + gap (~8% of pitch in this game)
    var pitches = [tileW / 0.92, tileH / 0.92];
    if (rowRuns.length >= 2) {
      var diffs = [];
      for (var k = 1; k < rowRuns.length; k++) {
        var d = rowRuns[k].start - rowRuns[k - 1].start;
        if (d > tileH * 0.9 && d < tileH * 1.8) diffs.push(d);
      }
      if (diffs.length) pitches.push(medianOf(diffs));
    }
    var pitch = clamp(medianOf(pitches), w * 0.08, w * 0.35);

    // fit the column origin: every run must sit on an integer column 0..4
    var pad = Math.max(0, (pitch - tileW) / 2);
    var bestGx = null, bestErr = Infinity;
    var expectedLeft = tall ? w * 0.0158 : null;
    colRuns.forEach(function (r2) {
      for (var col = 0; col < 5; col++) {
        var gx = r2.start - pad - col * pitch;
        if (gx < -pitch * 0.2 || gx + 5 * pitch > w + pitch * 0.2) continue;
        var err = 0;
        colRuns.forEach(function (r3) {
          var kk = Math.round((r3.start - pad - gx) / pitch);
          if (kk < 0 || kk > 4) { err += 6; return; }
          err += Math.abs(gx + kk * pitch + pad - r3.start) / pitch;
        });
        if (expectedLeft !== null) err += Math.abs(gx - expectedLeft) / (w * 0.12) * 0.35;
        if (err < bestErr) { bestErr = err; bestGx = gx; }
      }
    });
    if (bestGx === null) return fallback();

    // rows: the stack is top-anchored, so the first run is row 0
    var rowPitch = pitch;
    if (rowRuns.length >= 2) {
      var rdiffs = [];
      for (k = 1; k < rowRuns.length; k++) {
        var dd = rowRuns[k].start - rowRuns[k - 1].start;
        if (dd > tileH * 0.9 && dd < tileH * 1.8) rdiffs.push(dd);
      }
      if (rdiffs.length) rowPitch = clamp(medianOf(rdiffs), pitch * 0.85, pitch * 1.15);
    }
    var padY = Math.max(0, (rowPitch - tileH) / 2);
    var gy0 = rowRuns[0].start + y0 - padY;

    var rows;
    if (tall) {
      rows = 7;
    } else {
      rows = clamp(Math.round((h * 0.99 - gy0) / rowPitch), 1, 12);
    }

    return {
      x: Math.round(bestGx * 100) / 100,
      y: Math.round(gy0 * 100) / 100,
      w: Math.round(pitch * 5 * 100) / 100,
      h: Math.round(rowPitch * rows * 100) / 100,
      cols: 5,
      rows: rows,
      pitch: rowPitch,
      detected: true
    };
  }

  function cellRect(grid, col, row) {
    var cw = grid.w / grid.cols;
    var ch = grid.h / grid.rows;
    return { x: grid.x + col * cw, y: grid.y + row * ch, w: cw, h: ch };
  }

  /* ------------------------------------------------------------------ */
  /* occupancy                                                           */
  /* ------------------------------------------------------------------ */

  function modalColor(canvas, rect, inset) {
    inset = inset == null ? 0.14 : inset;
    var x0 = Math.round(rect.x + rect.w * inset);
    var y0 = Math.round(rect.y + rect.h * inset);
    var x1 = Math.round(rect.x + rect.w * (1 - inset));
    var y1 = Math.round(rect.y + rect.h * (1 - inset));
    var iw = Math.max(1, x1 - x0), ih = Math.max(1, y1 - y0);
    var d = ctx2d(canvas).getImageData(x0, y0, iw, ih).data;

    var bins = new Map();
    var total = iw * ih;
    for (var i = 0; i < d.length; i += 4) {
      var key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      bins.set(key, (bins.get(key) || 0) + 1);
    }
    var bestKey = 0, bestCount = -1;
    bins.forEach(function (count, key) {
      if (count > bestCount) { bestCount = count; bestKey = key; }
    });
    var r = 0, g = 0, b = 0, n = 0;
    var br = (bestKey >> 10) & 31, bg = (bestKey >> 5) & 31, bb = bestKey & 31;
    for (i = 0; i < d.length; i += 4) {
      if ((d[i] >> 3) === br && (d[i + 1] >> 3) === bg && (d[i + 2] >> 3) === bb) {
        r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
      }
    }
    r = n ? r / n : br * 8; g = n ? g / n : bg * 8; b = n ? b / n : bb * 8;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return { r: r, g: g, b: b, coverage: bestCount / total, sat: mx - mn, val: mx };
  }

  function regionStats(canvas, rect, inset) {
    inset = inset == null ? 0.18 : inset;
    var x0 = Math.round(rect.x + rect.w * inset);
    var y0 = Math.round(rect.y + rect.h * inset);
    var x1 = Math.round(rect.x + rect.w * (1 - inset));
    var y1 = Math.round(rect.y + rect.h * (1 - inset));
    var iw = Math.max(1, x1 - x0), ih = Math.max(1, y1 - y0);
    var d = ctx2d(canvas).getImageData(x0, y0, iw, ih).data;
    var n = d.length / 4;
    var r = 0, g = 0, b = 0, sat = 0, maxC = 0, lum = 0, lumSq = 0;
    for (var i = 0; i < d.length; i += 4) {
      var rr = d[i], gg = d[i + 1], bb = d[i + 2];
      r += rr; g += gg; b += bb;
      var mx = rr > gg ? (rr > bb ? rr : bb) : (gg > bb ? gg : bb);
      var mn = rr < gg ? (rr < bb ? rr : bb) : (gg < bb ? gg : bb);
      sat += mx - mn;
      if (mx > maxC) maxC = mx;
      var l = 0.299 * rr + 0.587 * gg + 0.114 * bb;
      lum += l; lumSq += l * l;
    }
    var meanLum = lum / n;
    return {
      r: r / n, g: g / n, b: b / n,
      sat: sat / n,
      max: maxC,
      std: Math.sqrt(Math.max(0, lumSq / n - meanLum * meanLum))
    };
  }

  function rectMean(canvas, x, y, w, h) {
    var d = ctx2d(canvas).getImageData(Math.round(x), Math.round(y),
      Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
    var n = d.length / 4, r = 0, g = 0, b = 0;
    for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    return { r: r / n, g: g / n, b: b / n };
  }

  /** Mean colour of the thin gap strips on all four sides of the cell. */
  function edgeMean(canvas, rect) {
    var sw = Math.max(2, Math.round(rect.w * 0.03));
    var sy = Math.round(rect.y + rect.h * 0.2);
    var sh = Math.max(2, Math.round(rect.h * 0.6));
    var sx = Math.round(rect.x + rect.w * 0.2);
    var sww = Math.max(2, Math.round(rect.w * 0.6));
    var parts = [
      rectMean(canvas, rect.x + 1, sy, sw, sh),
      rectMean(canvas, rect.x + rect.w - sw - 1, sy, sw, sh),
      rectMean(canvas, sx, rect.y + 1, sww, sw),
      rectMean(canvas, sx, rect.y + rect.h - sw - 1, sww, sw)
    ];
    var r = 0, g = 0, b = 0;
    parts.forEach(function (p) { r += p.r; g += p.g; b += p.b; });
    return { r: r / parts.length, g: g / parts.length, b: b / parts.length };
  }

  function occupancy(canvas, rect) {
    var m = modalColor(canvas, rect, 0.14);
    var st = regionStats(canvas, rect, 0.18);
    var edge = edgeMean(canvas, rect);
    var dist = Math.sqrt(
      Math.pow(st.r - edge.r, 2) + Math.pow(st.g - edge.g, 2) + Math.pow(st.b - edge.b, 2)
    );
    // Solid tile: an opaque, vivid block that differs from the gap around it,
    // carries bright text and is not photo texture.
    var occupied = dist > 42 && st.sat > 40 && st.max > 170 && st.std < 90;
    // Borderline (dark tile, dim text): still clearly different from the gap,
    // just below the bright-text bar. OCR + consensus decides; photo patches
    // with a low centre-vs-gap distance are never promoted.
    var uncertain = !occupied && dist > 42 && st.sat > 35 && st.max > 110 && st.std < 100;
    return {
      occupied: occupied,
      uncertain: uncertain,
      color: [Math.round(m.r), Math.round(m.g), Math.round(m.b)],
      coverage: m.coverage,
      sat: Math.round(st.sat),
      val: Math.round(st.max),
      dist: Math.round(dist),
      std: Math.round(st.std)
    };
  }

  /* ------------------------------------------------------------------ */
  /* tile crops and preprocessing                                        */
  /* ------------------------------------------------------------------ */

  var CROP = { top: 0.10, bottom: 0.10, left: 0.10, right: 0.10 };
  var CROP_VARIANTS = [
    CROP,
    { top: 0.07, bottom: 0.12, left: 0.08, right: 0.08 },
    { top: 0.10, bottom: 0.12, left: 0.17, right: 0.17 }
  ];

  function cropTile(canvas, rect, opts, targetH) {
    var o = (opts && typeof opts === 'object') ? opts : CROP;
    targetH = targetH || 240;
    var sx = rect.x + rect.w * o.left;
    var sy = rect.y + rect.h * o.top;
    var sw = rect.w * (1 - o.left - o.right);
    var sh = rect.h * (1 - o.top - o.bottom);
    var scale = Math.min(5, Math.max(2, targetH / sh));
    var c = document.createElement('canvas');
    c.width = Math.round(sw * scale);
    c.height = Math.round(sh * scale);
    c.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }

  function otsuThreshold(hist, total) {
    var sum = 0, i;
    for (i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0, wB = 0, best = 0, thr = 128;
    for (i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      var wF = total - wB;
      if (!wF) break;
      sumB += i * hist[i];
      var mB = sumB / wB, mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = i; }
    }
    return thr;
  }

  /**
   * Repaint the top band with the tile's own background, decide polarity,
   * contrast-stretch (optionally Otsu-binarise) and pad with white.
   */
  function preprocess(tileCanvas, invert, maskTop, otsu) {
    var w = tileCanvas.width, h = tileCanvas.height;

    var masked = document.createElement('canvas');
    masked.width = w; masked.height = h;
    var mctx = masked.getContext('2d');
    mctx.drawImage(tileCanvas, 0, 0);
    var frac = maskTop == null ? 0.30 : maskTop;
    if (frac > 0) {
      var md = mctx.getImageData(0, 0, w, h).data;
      var bins = new Map();
      for (var i0 = 0; i0 < md.length; i0 += 4) {
        var k0 = ((md[i0] >> 4) << 8) | ((md[i0 + 1] >> 4) << 4) | (md[i0 + 2] >> 4);
        bins.set(k0, (bins.get(k0) || 0) + 1);
      }
      var bk = 0, bc = -1;
      bins.forEach(function (v, k) { if (v > bc) { bc = v; bk = k; } });
      mctx.fillStyle = 'rgb(' +
        (((bk >> 8) & 15) * 16 + 8) + ',' +
        (((bk >> 4) & 15) * 16 + 8) + ',' +
        ((bk & 15) * 16 + 8) + ')';
      mctx.fillRect(0, 0, w, Math.round(h * frac));
    }

    var d = mctx.getImageData(0, 0, w, h).data;
    var lum = new Float32Array(w * h);
    var hist = new Uint32Array(32);
    var i, p;
    for (i = 0, p = 0; i < d.length; i += 4, p++) {
      var l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      lum[p] = l;
      hist[Math.min(31, l / 8 | 0)]++;
    }
    var bgBin = 0;
    for (i = 1; i < 32; i++) if (hist[i] > hist[bgBin]) bgBin = i;
    var bgLum = bgBin * 8 + 4;

    var tSum = 0, tN = 0;
    for (p = 0; p < lum.length; p++) {
      if (Math.abs(lum[p] - bgLum) > 40) { tSum += lum[p]; tN++; }
    }
    var textLum = tN ? tSum / tN : bgLum + 60;
    var doInvert = invert == null ? (textLum > bgLum) : invert;

    var mn = 255, mx = 0;
    for (p = 0; p < lum.length; p++) { if (lum[p] < mn) mn = lum[p]; if (lum[p] > mx) mx = lum[p]; }
    var range = Math.max(1, mx - mn);

    var vals = new Uint8ClampedArray(w * h);
    var fullHist = new Uint32Array(256);
    for (p = 0; p < lum.length; p++) {
      var v = (lum[p] - mn) / range * 255;
      if (doInvert) v = 255 - v;
      vals[p] = v;
      fullHist[Math.round(v)]++;
    }
    if (otsu) {
      var t = otsuThreshold(fullHist, w * h);
      for (p = 0; p < vals.length; p++) vals[p] = vals[p] <= t ? 0 : 255;
    }

    var pad = Math.round(h * 0.18);
    var out = document.createElement('canvas');
    out.width = w + pad * 2;
    out.height = h + pad * 2;
    var octx = out.getContext('2d');
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, out.width, out.height);
    var img = octx.createImageData(w, h);
    for (p = 0; p < vals.length; p++) {
      var q = p * 4;
      img.data[q] = img.data[q + 1] = img.data[q + 2] = vals[p];
      img.data[q + 3] = 255;
    }
    var tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(img, 0, 0);
    octx.drawImage(tmp, pad, pad);
    return { canvas: out, invert: doInvert };
  }

  /* ------------------------------------------------------------------ */
  /* text parsing, repair and candidate tiles                            */
  /* ------------------------------------------------------------------ */

  var CONFUSIONS = {
    l: ['1'], I: ['1'], '|': ['1'], i: ['1', 'j'], j: ['i'],
    O: ['0'], o: ['0', '5'], S: ['5'], s: ['5'],
    E: ['3'], Z: ['2'], A: ['4'], G: ['6'], q: ['9'],
    B: ['b', '8', '6'], m: ['w'], n: ['w'],
    K: ['k'], M: ['m'], T: ['t'], Q: ['q']
  };

  function cleanRaw(raw) {
    return String(raw || '').replace(/[^0-9A-Za-z]/g, '');
  }

  function repairText(raw) {
    var s = cleanRaw(raw);
    if (!s) return '';
    s = s.replace(/^[lI|]/, '1');
    s = s.replace(/([0-9])[lI|]/g, function (_, d) { return d + '1'; });
    s = s.replace(/^([0-9]*)O/, '$10');
    s = s.replace(/^([0-9]*)o/, '$10');
    s = s.replace(/vv$/i, 'w');
    return s;
  }

  function editDistance(a, b) {
    a = String(a); b = String(b);
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = new Array(n + 1);
    var cur = new Array(n + 1);
    var i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[n];
  }

  /** Parse one OCR string, snapping to the tile in its display window. */
  function parseRaw(raw, median) {
    var clean = repairText(raw);
    if (!clean) return null;
    var tok = root.Engine.parseToken(clean);
    if (!tok.ok) return null;
    var cand = (median && isFinite(median))
      ? root.Engine.resolveWithContext(tok, median)
      : tok.candidates[0];
    var snap = root.Engine.snapToTile(cand.value, cand.exponent);
    return {
      text: clean,
      token: tok,
      candidate: cand,
      tile: snap.tile,
      n: snap.n,
      inWindow: snap.inRange,
      ambiguous: tok.ambiguous
    };
  }

  /**
   * Repair by comparing the OCR text with the actual tile names around the
   * board's median. Catches arbitrary glyph slips ("3lw" -> "31w", "121vl" ->
   * "121v", "182i" -> "182j") instead of relying on a fixed confusion table.
   */
  function bestRepair(raw, median, clusters, color) {
    var rawL = cleanRaw(raw).toLowerCase();
    if (!rawL || !median) return null;
    var known = clusters ? colorLookup(clusters, color) : null;
    var lo = Math.max(1, median - 12);
    var hi = Math.min(root.Engine.MAX_EXPONENT, median + 12);
    var best = null;
    for (var n = lo; n <= hi; n++) {
      var disp = root.Engine.toSuffix(root.Engine.pow2(n));
      var d = editDistance(rawL, disp.toLowerCase());
      if (d > 2) continue;
      var score = d * 10 + Math.abs(n - median);
      if (known !== null && known !== undefined) score += (n === known ? -6 : 30);
      if (!best || score < best.score) best = { n: n, d: d, score: score, text: disp };
    }
    return best;
  }

  /* ------------------------------------------------------------------ */
  /* colour -> value clusters                                            */
  /* ------------------------------------------------------------------ */

  function colorDistance(a, b) {
    return Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2) + Math.pow(a[2] - b[2], 2));
  }

  /** Learn value clusters from tiles with confident, agreeing reads. */
  function buildColorClusters(cells) {
    var clusters = [];
    cells.forEach(function (c) {
      if (!c.occupied || !c.dec || !c.dec.best || c.dec.best.support < 2) return;
      if (c.dec.second && c.dec.margin < 1.5) return;
      var color = c.color, n = c.dec.best.n;
      var hit = null;
      for (var i = 0; i < clusters.length; i++) {
        if (colorDistance(clusters[i].color, color) < 26) { hit = clusters[i]; break; }
      }
      if (!hit) {
        clusters.push({ color: color, n: n, weight: 1 });
      } else if (hit.n === n) {
        hit.weight++;
      } else {
        hit.conflict = true;
      }
    });
    return clusters.filter(function (c) { return !c.conflict; });
  }

  function colorLookup(clusters, color) {
    if (!clusters) return null;
    for (var i = 0; i < clusters.length; i++) {
      if (colorDistance(clusters[i].color, color) < 26) return clusters[i].n;
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* hypothesis ensemble                                                 */
  /* ------------------------------------------------------------------ */

  // H1/H2 run for every tile; H3..H12 only for tiles the first two disagree on
  // or that are borderline. The sweep covers crown masks, wide crops, both
  // polarities and a second engine (LSTM) so strong-but-wrong single reads die.
  var HYP = [
    { crop: 0, mask: 0.30, otsu: false, h: 240, engine: 'legacy' },               // H1 primary
    { crop: 1, mask: 0.24, otsu: true,  h: 210, engine: 'legacy' },               // H2 independent check
    { crop: 0, mask: 0.24, otsu: false, h: 240, engine: 'legacy' },               // H3
    { crop: 0, mask: 0.24, otsu: false, h: 240, engine: 'legacy', flip: true },   // H4
    { crop: 2, mask: 0.24, otsu: false, h: 280, engine: 'legacy' },               // H5 wide crop
    { crop: 2, mask: 0.24, otsu: false, h: 280, engine: 'legacy', flip: true },   // H6
    { crop: 0, mask: 0.36, otsu: false, h: 260, engine: 'legacy' },               // H7 crown mask
    { crop: 2, mask: 0.20, otsu: false, h: 240, engine: 'legacy' },               // H8
    { crop: 2, mask: 0.20, otsu: false, h: 240, engine: 'legacy', flip: true },   // H9
    { crop: 0, mask: 0.28, otsu: false, h: 240, engine: 'lstm' },                 // H10 second engine
    { crop: 2, mask: 0.24, otsu: false, h: 280, engine: 'lstm' },                 // H11
    { crop: 2, mask: 0.24, otsu: false, h: 280, engine: 'lstm', flip: true }      // H12
  ];

  async function runHyp(canvas, rect, hyp, workers) {
    var tile = cropTile(canvas, rect, CROP_VARIANTS[hyp.crop], hyp.h);
    var prep = preprocess(tile, undefined, hyp.mask, hyp.otsu);
    if (hyp.flip) prep = preprocess(tile, !prep.invert, hyp.mask, hyp.otsu);
    var w = hyp.engine === 'lstm' ? workers.lstm : workers.legacy;
    var res = await w.recognize(prep.canvas);
    return {
      raw: cleanRaw(res.data.text),
      conf: res.data.confidence || 0,
      invert: prep.invert,
      hyp: hyp
    };
  }

  function decideFrom(cell, results, median, clusters) {
    var votes = {};
    var known = clusters ? colorLookup(clusters, cell.color) : null;
    var parsedCount = 0;
    results.forEach(function (r) {
      var p = parseRaw(r.raw, median);
      r.parsed = p;
      if (!p) return;
      parsedCount++;
      var w = 1 + Math.min(60, r.conf || 0) / 30;
      if (p.inWindow) w += 1;
      if (median) {
        var d = Math.abs(p.n - median);
        if (d <= 12) w += 1.5;
        else if (d > 30) w -= 2;
      }
      if (known !== null && known !== undefined) w += (p.n === known ? 3 : -2.5);
      var v = votes[p.n];
      if (!v) v = votes[p.n] = { n: p.n, weight: 0, support: 0, conf: 0, inWindow: false, raw: '' };
      v.weight += w;
      v.support += 1;
      if ((r.conf || 0) > v.conf) { v.conf = r.conf || 0; v.raw = r.raw; }
      v.inWindow = v.inWindow || p.inWindow;
    });
    var list = Object.keys(votes).map(function (k) { return votes[k]; });
    list.sort(function (a, b) {
      return b.weight - a.weight || b.support - a.support || b.conf - a.conf;
    });
    var best = list[0] || null;
    var second = list[1] || null;
    return {
      best: best,
      second: second,
      margin: best ? best.weight - (second ? second.weight : 0) : 0,
      parsedCount: parsedCount,
      known: known
    };
  }

  function isSolid(dec, median) {
    if (!dec || !dec.best) return false;
    if (median && Math.abs(dec.best.n - median) > 12) return false;
    if (dec.best.support < 2) return false;
    if (dec.second && dec.margin < 1.0) return false;
    return true;
  }

  function robustMedian(list) {
    var ns = list.filter(function (v) { return v > 0; }).sort(function (a, b) { return a - b; });
    if (!ns.length) return 0;
    var med = ns[Math.floor(ns.length / 2)];
    if (ns.length >= 4) {
      var inl = ns.filter(function (n) { return Math.abs(n - med) <= 30; });
      if (inl.length >= 2) med = inl[Math.floor(inl.length / 2)];
    }
    return med;
  }

  /* ------------------------------------------------------------------ */
  /* full read                                                           */
  /* ------------------------------------------------------------------ */

  async function readGrid(canvas, grid, onProgress) {
    function progress(done, total, cell, retry) {
      if (onProgress) onProgress({ stage: 'ocr', done: done, total: total, cell: cell, retry: !!retry });
    }

    // 1. occupancy for every cell
    var cells = [];
    for (var row = 0; row < grid.rows; row++) {
      for (var col = 0; col < grid.cols; col++) {
        var rect = cellRect(grid, col, row);
        var occ = occupancy(canvas, rect);
        cells.push({
          col: col, row: row, rect: rect,
          occupied: occ.occupied, uncertain: occ.uncertain,
          color: occ.color, occ: occ, results: []
        });
      }
    }
    var targets = cells.filter(function (c) { return c.occupied || c.uncertain; });
    if (!targets.length) {
      return { cells: cells, median: 0, occupied: [], note: 'No tiles found. Adjust the grid and try again.' };
    }

    var workers = { legacy: await getWorker(), lstm: null };
    async function ensureLstm() {
      if (!workers.lstm) workers.lstm = await getLstmWorker();
    }

    // 2. pass 1: primary hypothesis on every target
    for (var i = 0; i < targets.length; i++) {
      progress(i, targets.length, targets[i]);
      try {
        targets[i].results.push(await runHyp(canvas, targets[i].rect, HYP[0], workers));
      } catch (e) {
        targets[i].error = e.message;
      }
    }
    targets.forEach(function (c) {
      c.h1 = c.results[0] ? parseRaw(c.results[0].raw, undefined) : null;
    });
    var median = robustMedian(targets.filter(function (c) { return c.occupied && c.h1; })
      .map(function (c) { return c.h1.n; }));

    // 3. pass 2: independent check hypothesis
    for (i = 0; i < targets.length; i++) {
      progress(i, targets.length, targets[i], true);
      try {
        targets[i].results.push(await runHyp(canvas, targets[i].rect, HYP[1], workers));
      } catch (e) { /* leave as one hypothesis */ }
    }

    // 4. decide with two hypotheses
    targets.forEach(function (c) {
      c.dec = decideFrom(c, c.results, median, null);
      c.solid = c.occupied && isSolid(c.dec, median);
    });
    median = robustMedian(targets.filter(function (c) { return c.solid; })
      .map(function (c) { return c.dec.best.n; })) || median;

    // 5. re-read disagreements and uncertain cells with the full ensemble
    var disputed = targets.filter(function (c) { return !isSolid(c.dec, median); });
    for (i = 0; i < disputed.length; i++) {
      var dc = disputed[i];
      for (var hi = 2; hi < HYP.length; hi++) {
        progress(i, disputed.length, dc, true);
        try {
          if (HYP[hi].engine === 'lstm') await ensureLstm();
          dc.results.push(await runHyp(canvas, dc.rect, HYP[hi], workers));
        } catch (e) { /* keep going */ }
      }
    }

    // 6. decide again with everything + learned colour clusters
    targets.forEach(function (c) { c.dec = decideFrom(c, c.results, median, null); });
    median = robustMedian(targets.filter(function (c) { return isSolid(c.dec, median) || (c.occupied && c.dec.best); })
      .map(function (c) { return c.dec.best.n; })) || median;
    var clusters = buildColorClusters(targets);
    targets.forEach(function (c) {
      c.dec = decideFrom(c, c.results, median, clusters);
      c.solid = isSolid(c.dec, median);
    });

    // 7. finalise each target: ensemble winner, else best tile-name repair
    targets.forEach(function (c) {
      var dec = c.dec;
      var parsed = null;
      var source = null;
      if (dec.best && (c.solid || (c.occupied && median && Math.abs(dec.best.n - median) <= 12 && dec.best.support >= 1))) {
        parsed = parseRaw(dec.best.raw, median);
        source = 'ensemble';
      }
      if (c.occupied && (!parsed || !c.solid)) {
        var rep = null;
        c.results.forEach(function (r) {
          var candidate = bestRepair(r.raw, median, clusters, c.color);
          if (candidate && (!rep || candidate.score < rep.score)) rep = candidate;
        });
        if (rep && (!parsed || rep.d <= 1)) {
          var rp = parseRaw(rep.text, median);
          if (rp) { parsed = rp; source = 'repair'; }
        }
      }
      c.parsed = parsed;
      c.source = source;
      c.rawText = parsed ? (dec.best ? dec.best.raw : parsed.text) : (c.results[0] ? c.results[0].raw : '');
      c.confidence = dec.best ? dec.best.conf : (c.results[0] ? c.results[0].conf : 0);
      if (c.uncertain && parsed) {
        // a borderline cell with a real read is a tile
        c.occupied = true;
      }
    });

    // 8. final median, ambiguity resolution and sanity flags
    var finals = targets.filter(function (c) { return c.occupied && c.parsed; });
    median = robustMedian(finals.map(function (c) { return c.parsed.n; })) || median;
    finals.forEach(function (c) {
      if (c.parsed.token && c.parsed.token.ambiguous) {
        var cand = root.Engine.resolveWithContext(c.parsed.token, median);
        var snap = root.Engine.snapToTile(cand.value, cand.exponent);
        c.parsed.candidate = cand;
        c.parsed.tile = snap.tile;
        c.parsed.n = snap.n;
        c.parsed.inWindow = snap.inRange;
      }
    });

    // colour consistency between final values
    var finalClusters = buildColorClusters(targets);
    targets.forEach(function (c) {
      if (!c.occupied || !c.parsed) { return; }
      var known = colorLookup(finalClusters, c.color);
      c.colorConflict = known !== null && Math.abs(known - c.parsed.n) > 2;
    });

    targets.forEach(function (c) {
      if (!c.occupied) { c.parsed = null; c.status = 'empty'; return; }
      if (!c.parsed) { c.status = 'fail'; return; }
      var offScale = median && Math.abs(c.parsed.n - median) > 30;
      c.offScale = offScale;
      if (offScale || c.colorConflict) c.status = 'check';
      else if (c.source === 'repair') c.status = 'check';
      else if (c.solid && c.parsed.inWindow) c.status = 'ok';
      else if (c.parsed.inWindow && c.dec && c.dec.best && c.dec.best.support >= 2) c.status = 'ok';
      else c.status = 'check';
    });

    return {
      cells: cells,
      median: median,
      occupied: cells.filter(function (c) { return c.occupied; }),
      clusters: clusters
    };
  }

  root.OCR = {
    loadImage: loadImage,
    canvasFromImage: canvasFromImage,
    detectGrid: detectGrid,
    cellRect: cellRect,
    occupancy: occupancy,
    modalColor: modalColor,
    regionStats: regionStats,
    preprocess: preprocess,
    cropTile: cropTile,
    readGrid: readGrid,
    repairText: repairText,
    parseRaw: parseRaw,
    bestRepair: bestRepair,
    editDistance: editDistance,
    HYP: HYP,
    setProgress: setProgress,
    dispose: dispose
  };
}(typeof window !== 'undefined' ? window : globalThis));
