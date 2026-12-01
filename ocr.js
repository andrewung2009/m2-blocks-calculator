/*
 * M2 Blocks Calculator — screenshot reader.
 * Runs Tesseract.js locally from ./vendor. No network, no uploads.
 *
 * Pipeline:
 *   1. find the 5 tile lanes with a saturation/brightness mask
 *   2. work out the square grid pitch and the 7 rows
 *   3. mark occupied cells by modal-colour coverage
 *   4. crop / contrast-stretch / upscale each tile, pick the text polarity
 *   5. OCR with a digit+letter whitelist, then snap to the exact tile
 *   6. cross-check with colour and board-scale sanity, flag anything odd
 */
(function (root) {
  'use strict';

  var BASE = new URL('.', location.href).href;
  var workerPromise = null;
  var progressCb = null;

  function setProgress(fn) { progressCb = fn; }

  function emit(m) { if (progressCb) { try { progressCb(m); } catch (e) {} } }

  /* ------------------------------------------------------------------ */
  /* tesseract worker                                                    */
  /* ------------------------------------------------------------------ */

  function getWorker() {
    if (workerPromise) return workerPromise;
    if (typeof Tesseract === 'undefined') {
      return Promise.reject(new Error('Tesseract failed to load (vendor/tesseract.min.js).'));
    }
    workerPromise = Tesseract.createWorker('eng', 0, {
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
    }).catch(function (err) {
      workerPromise = null;
      throw err;
    });
    return workerPromise;
  }

  function dispose() {
    if (workerPromise) {
      workerPromise.then(function (w) { return w.terminate(); }).catch(function () {});
      workerPromise = null;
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

  function rgb(r, g, b) { return 'rgb(' + r + ',' + g + ',' + b + ')'; }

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

  /**
   * Find the board. Returns pixel coordinates plus rows/cols.
   * Falls back to proportional defaults when the mask finds nothing usable.
   */
  function detectGrid(canvas) {
    var w = canvas.width, h = canvas.height;
    var data = ctx2d(canvas).getImageData(0, 0, w, h).data;

    // Full phone screenshot (tall) vs a cropped board (roughly square).
    var tall = (h / w) > 1.6;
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
      return (r2.end - r2.start + 1) >= w * 0.05;
    });

    var fallback = function () {
      return {
        x: Math.round(w * 0.0236), y: Math.round(h * 0.1119),
        w: Math.round(w * 0.9514), h: Math.round(h * 0.6081),
        cols: 5, rows: 7, detected: false
      };
    };

    if (colRuns.length < 3) return fallback();

    // keep the strongest five runs, then sort by x
    colRuns.sort(function (a, b) { return b.area - a.area; });
    colRuns = colRuns.slice(0, 5).sort(function (a, b) { return a.start - b.start; });
    if (colRuns.length < 3) return fallback();

    var gx0 = colRuns[0].start;
    var gx1 = colRuns[colRuns.length - 1].end;
    var gw = gx1 - gx0;
    var cols = 5;
    var pitch = gw / cols;

    // rows: project the mask inside the board's x range
    var rowCount = new Float64Array(mh);
    for (y = 0; y < mh; y++) {
      var s2 = 0;
      for (x = gx0; x <= gx1; x++) s2 += mask[y * w + x];
      rowCount[y] = s2;
    }
    var rowRuns = runsAbove(rowCount, gw * 0.02).filter(function (r2) {
      return (r2.end - r2.start + 1) >= pitch * 0.35;
    });
    if (!rowRuns.length) return fallback();

    var firstRowTop = rowRuns[0].start + y0;
    var tops = rowRuns.map(function (r2) { return r2.start + y0; });
    var diffs = [];
    for (var k = 1; k < tops.length; k++) {
      var d = tops[k] - tops[k - 1];
      if (d > pitch * 0.6 && d < pitch * 1.6) diffs.push(d);
    }
    var rowPitch = diffs.length ? medianOf(diffs) : pitch;

    // the board floor is the bottom of the last lane; the game uses 7 rows
    var rows = 7;
    if (!tall) {
      var cropBottom = h * 0.99;
      rows = Math.max(1, Math.min(12, Math.round((cropBottom - firstRowTop) / rowPitch)));
    }
    var boardBottom = Math.min(h * 0.98, firstRowTop + rowPitch * rows);
    var gridH = rowPitch * rows;

    return {
      x: gx0,
      y: firstRowTop,
      w: gw,
      h: gridH,
      cols: cols,
      rows: rows,
      pitch: rowPitch,
      detected: true,
      boardBottom: boardBottom
    };
  }

  function cellRect(grid, col, row) {
    var cw = grid.w / grid.cols;
    var ch = grid.h / grid.rows;
    return {
      x: grid.x + col * cw,
      y: grid.y + row * ch,
      w: cw,
      h: ch
    };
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
    // average the real pixels in the winning bucket
    var r = 0, g = 0, b = 0, n = 0;
    var br = (bestKey >> 10) & 31, bg = (bestKey >> 5) & 31, bb = bestKey & 31;
    for (i = 0; i < d.length; i += 4) {
      if ((d[i] >> 3) === br && (d[i + 1] >> 3) === bg && (d[i + 2] >> 3) === bb) {
        r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
      }
    }
    r = n ? r / n : br * 8; g = n ? g / n : bg * 8; b = n ? b / n : bb * 8;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return {
      r: r, g: g, b: b,
      coverage: bestCount / total,
      sat: mx - mn,
      val: mx
    };
  }

  function occupancy(canvas, rect) {
    var m = modalColor(canvas, rect, 0.14);
    var st = regionStats(canvas, rect, 0.18);
    var edge = edgeMean(canvas, rect);
    var dist = Math.sqrt(
      Math.pow(st.r - edge.r, 2) +
      Math.pow(st.g - edge.g, 2) +
      Math.pow(st.b - edge.b, 2)
    );
    // A tile is an opaque, vivid block that differs from the gap around it.
    // The max-channel test catches the white/dark text; the std test rejects
    // the textured photo showing through empty cells.
    var occupied = dist > 45 && st.sat > 45 && st.max > 180 && st.std < 85;
    return {
      occupied: occupied,
      color: [Math.round(m.r), Math.round(m.g), Math.round(m.b)],
      coverage: m.coverage,
      sat: Math.round(st.sat),
      val: Math.round(st.max),
      dist: Math.round(dist),
      std: Math.round(st.std)
    };
  }

  /** Mean colour, mean saturation and luminance spread of an inset region. */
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

  /** Mean colour of the thin gap strips just inside the cell's left/right edges. */
  function edgeMean(canvas, rect) {
    var sw = Math.max(2, Math.round(rect.w * 0.03));
    var sy = Math.round(rect.y + rect.h * 0.2);
    var sh = Math.max(2, Math.round(rect.h * 0.6));
    var a = rectMean(canvas, rect.x + 1, sy, sw, sh);
    var b = rectMean(canvas, rect.x + rect.w - sw - 1, sy, sw, sh);
    return { r: (a.r + b.r) / 2, g: (a.g + b.g) / 2, b: (a.b + b.b) / 2 };
  }

  function rectMean(canvas, x, y, w, h) {
    var d = ctx2d(canvas).getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
    var n = d.length / 4, r = 0, g = 0, b = 0;
    for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    return { r: r / n, g: g / n, b: b / n };
  }

  /* ------------------------------------------------------------------ */
  /* tile crops and OCR                                                  */
  /* ------------------------------------------------------------------ */

  var CROP = { top: 0.10, bottom: 0.10, left: 0.10, right: 0.10 };
  var CROP_VARIANTS = [
    CROP,
    { top: 0.07, bottom: 0.12, left: 0.08, right: 0.08 }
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

  /** Decide whether the text is lighter than the tile, then produce ink-on-paper. */
  function preprocess(tileCanvas, invert, maskTop) {
    var w = tileCanvas.width, h = tileCanvas.height;

    // Repaint the top band with the tile's own background colour. This removes
    // crowns, stars and other decorations without clipping the digits.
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

    var src = mctx.getImageData(0, 0, w, h);
    var d = src.data;

    var lum = new Float32Array(w * h);
    var hist = new Uint32Array(32);
    for (var i = 0, p = 0; i < d.length; i += 4, p++) {
      var l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      lum[p] = l;
      hist[Math.min(31, l / 8 | 0)]++;
    }
    var bgBin = 0;
    for (i = 1; i < 32; i++) if (hist[i] > hist[bgBin]) bgBin = i;
    var bgLum = bgBin * 8 + 4;

    // pixels far from the background are glyphs
    var tSum = 0, tN = 0;
    for (p = 0; p < lum.length; p++) {
      if (Math.abs(lum[p] - bgLum) > 40) { tSum += lum[p]; tN++; }
    }
    var textLum = tN ? tSum / tN : bgLum + 60;
    var doInvert = invert == null ? (textLum > bgLum) : invert;

    // contrast stretch + polarity
    var mn = 255, mx = 0;
    for (p = 0; p < lum.length; p++) { if (lum[p] < mn) mn = lum[p]; if (lum[p] > mx) mx = lum[p]; }
    var range = Math.max(1, mx - mn);

    var pad = Math.round(h * 0.18);
    var out = document.createElement('canvas');
    out.width = w + pad * 2;
    out.height = h + pad * 2;
    var octx = out.getContext('2d');
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, out.width, out.height);
    var img = octx.createImageData(w, h);
    for (p = 0; p < lum.length; p++) {
      var v = (lum[p] - mn) / range * 255;
      if (doInvert) v = 255 - v;
      var q = p * 4;
      img.data[q] = img.data[q + 1] = img.data[q + 2] = v;
      img.data[q + 3] = 255;
    }
    var tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(img, 0, 0);
    octx.drawImage(tmp, pad, pad);
    return { canvas: out, invert: doInvert };
  }

  var CONFUSIONS = {
    l: ['1'], I: ['1'], '|': ['1'], i: ['1', 'j'], j: ['i'],
    O: ['0'], o: ['0', '5'], S: ['5'], s: ['5'],
    E: ['3'], Z: ['2'], A: ['4'], G: ['6'], q: ['9'],
    B: ['b', '8', '6'], m: ['w'], n: ['w'],
    K: ['k'], M: ['m'], T: ['t'], Q: ['q']
  };

  function repairText(raw) {
    var s = String(raw || '').replace(/[^0-9A-Za-z]/g, '');
    if (!s) return '';
    s = s.replace(/^[lI|]/, '1');
    s = s.replace(/([0-9])[lI|]/g, function (_, d) { return d + '1'; });
    s = s.replace(/^([0-9]*)O/, '$10');
    s = s.replace(/^([0-9]*)o/, '$10');
    s = s.replace(/vv$/i, 'w');
    return s;
  }

  /** All single-character confusion repairs, capped for sanity. */
  function repairCandidates(raw) {
    var base = String(raw || '').replace(/[^0-9A-Za-z]/g, '');
    if (!base || base.length > 6) return base ? [base] : [];
    var out = Object.create(null);
    var chars = base.split('');
    var combos = [''];
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      var opts = [ch];
      if (CONFUSIONS[ch]) {
        CONFUSIONS[ch].forEach(function (alt) { if (alt !== ch && opts.indexOf(alt) === -1) opts.push(alt); });
      }
      var next = [];
      for (var j = 0; j < combos.length; j++) {
        for (var k = 0; k < opts.length; k++) next.push(combos[j] + opts[k]);
      }
      combos = next;
      if (combos.length > 64) break;
    }
    combos.forEach(function (c) { out[c] = true; });

    // stray edge strokes from crowns and borders ("121vl" -> "121v")
    var edges = ['l', 'I', '|'];
    edges.forEach(function (ch) {
      if (base.charAt(base.length - 1) === ch && base.length > 1) out[base.slice(0, -1)] = true;
      if (base.charAt(0) === ch && base.length > 1) out[base.slice(1)] = true;
    });

    return Object.keys(out);
  }

  function editDistance(a, b) {
    a = String(a); b = String(b);
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = new Array(n + 1);
    var cur = new Array(n + 1);
    for (var j = 0; j <= n; j++) prev[j] = j;
    for (var i = 1; i <= m; i++) {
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

  function tryParse(text, contextLog2) {
    var clean = repairText(text);
    if (!clean) return null;
    var tok = root.Engine.parseToken(clean);
    if (!tok.ok) return null;
    // First pass has no context: trust the printed case (lowercase = ladder
    // letter, uppercase K/M/B/T/Q = short unit). Only use the board's scale
    // to disambiguate once a median exists.
    var cand = (contextLog2 && isFinite(contextLog2))
      ? root.Engine.resolveWithContext(tok, contextLog2)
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

  async function recognizeCell(worker, canvas, rect, contextLog2) {
    var tile = cropTile(canvas, rect);
    var first = preprocess(tile);
    var res = await worker.recognize(first.canvas);
    var parsed = tryParse(res.data.text, contextLog2);
    var confidence = res.data.confidence || 0;

    if (!parsed || confidence < 45) {
      var second = preprocess(tile, !first.invert);
      var res2 = await worker.recognize(second.canvas);
      var parsed2 = tryParse(res2.data.text, contextLog2);
      var conf2 = res2.data.confidence || 0;
      if (parsed2 && (!parsed || conf2 > confidence)) {
        parsed = parsed2; confidence = conf2;
      }
    }
    return {
      rawText: res.data.text.replace(/\s+/g, ' ').trim(),
      parsed: parsed,
      confidence: confidence
    };
  }

  /* ------------------------------------------------------------------ */
  /* full read                                                           */
  /* ------------------------------------------------------------------ */

  async function readGrid(canvas, grid, onProgress) {
    var cells = [];
    for (var row = 0; row < grid.rows; row++) {
      for (var col = 0; col < grid.cols; col++) {
        var rect = cellRect(grid, col, row);
        var occ = occupancy(canvas, rect);
        cells.push({ col: col, row: row, rect: rect, occupied: occ.occupied, color: occ.color });
      }
    }
    var occupied = cells.filter(function (c) { return c.occupied; });
    if (!occupied.length) {
      return { cells: cells, median: 0, note: 'No tiles found. Adjust the grid and try again.' };
    }

    var worker = await getWorker();
    for (var k = 0; k < occupied.length; k++) {
      if (onProgress) onProgress({ stage: 'ocr', done: k, total: occupied.length, cell: occupied[k] });
      try {
        var r = await recognizeCell(worker, canvas, occupied[k].rect, 0);
        occupied[k].rawText = r.rawText;
        occupied[k].parsed = r.parsed;
        occupied[k].confidence = r.confidence;
      } catch (e) {
        occupied[k].parsed = null;
        occupied[k].confidence = 0;
        occupied[k].error = e.message;
      }
    }

    // board-scale median, robust against a wild misread
    var ns = occupied.filter(function (c) { return c.parsed; }).map(function (c) { return c.parsed.n; });
    ns.sort(function (a, b) { return a - b; });
    var median = ns.length ? ns[Math.floor(ns.length / 2)] : 0;
    if (ns.length >= 4) {
      var inliers = ns.filter(function (n) { return Math.abs(n - median) <= 30; });
      if (inliers.length >= 2) median = inliers[Math.floor(inliers.length / 2)];
    }

    // rescue cells that parsed off-scale or not at all
    if (median) {
      occupied.forEach(function (c) {
        var need = !c.parsed || Math.abs(c.parsed.n - median) > 12;
        if (!need) return;
        var best = null, bestScore = Infinity;
        repairCandidates(c.rawText).forEach(function (text) {
          var t = tryParse(text, median);
          if (!t) return;
          var d = Math.abs(t.n - median);
          if (d > 10) return;
          var score = (t.inWindow ? 0 : 1000) + d * 10 + editDistance(text, c.rawText);
          if (score < bestScore) { bestScore = score; best = t; }
        });
        if (best) c.parsed = best;
      });
    }

    // rescue cells still off-scale with alternate crops and polarity
    if (median) {
      for (var ri = 0; ri < occupied.length; ri++) {
        var cell = occupied[ri];
        if (cell.parsed && Math.abs(cell.parsed.n - median) <= 12) continue;
        var bestCell = cell.parsed;
        var bestScore = bestCell
          ? (bestCell.inWindow ? 0 : 500) + Math.abs(bestCell.n - median) * 10
          : Infinity;
        var bestConf = cell.confidence || 0;
        var MASKS = [0.24, 0.28, 0.32, 0.36, 0.40];
        for (var vi = 0; vi < CROP_VARIANTS.length; vi++) {
          var tile = cropTile(canvas, cell.rect, CROP_VARIANTS[vi], 260);
          for (var mi = 0; mi < MASKS.length; mi++) {
            var auto = preprocess(tile, undefined, MASKS[mi]);
            var attempts = [auto, preprocess(tile, !auto.invert, MASKS[mi])];
            for (var ai = 0; ai < attempts.length; ai++) {
              if (onProgress) onProgress({ stage: 'ocr', done: ri, total: occupied.length, cell: cell, retry: true });
              var rr = await worker.recognize(attempts[ai].canvas);
              var tt = tryParse(rr.data.text, median);
              if (!tt || Math.abs(tt.n - median) > 12) continue;
              var sc = (tt.inWindow ? 0 : 500) + Math.abs(tt.n - median) * 10;
              var cc = rr.data.confidence || 0;
              if (sc < bestScore || (sc === bestScore && cc > bestConf)) {
                bestScore = sc; bestCell = tt; bestConf = cc;
              }
            }
          }
        }
        if (bestCell) {
          cell.parsed = bestCell;
          cell.confidence = bestConf;
          cell.rescued = true;
        }
      }
    }

    // resolve case ambiguity with the board's scale
    if (median) {
      occupied.forEach(function (c) {
        if (!c.parsed || !c.parsed.token || !c.parsed.token.ambiguous) return;
        var cand = root.Engine.resolveWithContext(c.parsed.token, median);
        var snap = root.Engine.snapToTile(cand.value, cand.exponent);
        c.parsed.candidate = cand;
        c.parsed.tile = snap.tile;
        c.parsed.n = snap.n;
        c.parsed.inWindow = snap.inRange;
      });
    }

    // flags: board-scale sanity and colour consistency
    var byColor = new Map();
    occupied.forEach(function (c) {
      if (!c.parsed) return;
      var key = c.color.join(',');
      if (!byColor.has(key)) byColor.set(key, []);
      byColor.get(key).push(c);
    });
    byColor.forEach(function (group) {
      if (group.length < 2) return;
      var first = group[0].parsed.n;
      if (group.some(function (c) { return Math.abs(c.parsed.n - first) > 2; })) {
        group.forEach(function (c) { c.colorConflict = true; });
      }
    });
    occupied.forEach(function (c) {
      if (!c.parsed) { c.status = 'fail'; return; }
      var offScale = median && Math.abs(c.parsed.n - median) > 30;
      c.offScale = offScale;
      if (offScale || c.colorConflict) c.status = 'check';
      else if (c.parsed.inWindow) c.status = 'ok';
      else c.status = 'check';
    });

    return { cells: cells, median: median, occupied: occupied };
  }

  root.OCR = {
    loadImage: loadImage,
    canvasFromImage: canvasFromImage,
    detectGrid: detectGrid,
    cellRect: cellRect,
    occupancy: occupancy,
    modalColor: modalColor,
    preprocess: preprocess,
    cropTile: cropTile,
    readGrid: readGrid,
    repairText: repairText,
    setProgress: setProgress,
    dispose: dispose
  };
}(typeof window !== 'undefined' ? window : globalThis));
