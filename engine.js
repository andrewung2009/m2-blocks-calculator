/*
 * M2 Blocks Calculator — math engine
 * No dependencies. Works in the browser (window.Engine) and in Node (module.exports).
 *
 * Notation: the game prints huge values as a 1-3 digit mantissa plus a suffix.
 *   K M B T Q  = 10^3 10^6 10^9 10^12 10^15
 *   a .. z     = 10^18 .. 10^93   (step 3)
 *   aa, ab ... = 10^96 onward     (base-26, a=0)
 * Tiles are always powers of two; the game truncates the mantissa, so "62w"
 * covers [62e84, 63e84) and exactly one power of two lives in that window.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var LETTERS = 'abcdefghijklmnopqrstuvwxyz';
  var SHORT = { K: 3, M: 6, B: 9, T: 12, Q: 15 };
  var SHORT_BY_EXP = { 3: 'K', 6: 'M', 9: 'B', 12: 'T', 15: 'Q' };
  var ZERO = 0n, ONE = 1n, TEN = 10n;

  /* ------------------------------------------------------------------ */
  /* basic big-number helpers                                            */
  /* ------------------------------------------------------------------ */

  function pow10(n) {
    if (n < 0) throw new RangeError('pow10(' + n + ')');
    return TEN ** BigInt(n);
  }

  function pow2(n) {
    if (n < 0) throw new RangeError('pow2(' + n + ')');
    return ONE << BigInt(n);
  }

  function bitLength(v) {
    return v.toString(2).length;
  }

  function floorLog2(v) {
    return bitLength(v) - 1;
  }

  /** Fractional log2 of a BigInt, accurate to ~15 significant digits. */
  function log2f(v) {
    if (v <= ZERO) return -Infinity;
    var bl = bitLength(v);
    if (bl <= 53) return Math.log2(Number(v));
    var shift = bl - 53;
    var top = Number(v >> BigInt(shift));
    return Math.log2(top) + shift;
  }

  function popcount(v) {
    var c = 0;
    while (v > ZERO) {
      c += Number(v & ONE);
      v >>= ONE;
    }
    return c;
  }

  function groupDigits(v) {
    var s = v.toString();
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /* ------------------------------------------------------------------ */
  /* suffix ladder                                                       */
  /* ------------------------------------------------------------------ */

  function letterIndex(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 96);
    return n - 1;
  }

  function lettersFor(i) {
    var n = i + 1, out = '';
    while (n > 0) {
      n -= 1;
      out = LETTERS[n % 26] + out;
      n = Math.floor(n / 26);
    }
    return out;
  }

  function suffixForExponent(exp) {
    if (exp === 0) return '';
    if (SHORT_BY_EXP[exp]) return SHORT_BY_EXP[exp];
    return lettersFor((exp - 18) / 3);
  }

  function exponentForSuffix(suf) {
    if (!suf) return 0;
    if (SHORT[suf] !== undefined) return SHORT[suf];
    var lower = suf.toLowerCase();
    if (!/^[a-z]{1,4}$/.test(lower)) return null;
    return 18 + 3 * letterIndex(lower);
  }

  /** 62w -> "62w"; 2^290 -> "1x"; 999 -> "999". Truncates like the game. */
  function toSuffix(v) {
    v = BigInt(v);
    if (v < 1000n) return v.toString();
    var len = v.toString().length;
    var exp = Math.floor((len - 1) / 3) * 3;
    var mant = v / pow10(exp);
    return mant.toString() + suffixForExponent(exp);
  }

  /* ------------------------------------------------------------------ */
  /* parsing                                                             */
  /* ------------------------------------------------------------------ */

  /**
   * Parse one token. Case-faithful: uppercase K/M/B/T/Q are the short units,
   * lowercase a-z are ladder letters. For a single lowercase k/m/b/t/q an
   * alternative short-unit reading is returned so callers with context can
   * disambiguate (OCR does this against the median board value).
   *
   * Returns { ok, digits, suffix, exponent, value, candidates, ambiguous }.
   */
  function parseToken(raw) {
    if (raw === null || raw === undefined) return { ok: false, error: 'empty' };
    var text = String(raw).trim().replace(/[,\s_]/g, '');
    if (!text) return { ok: false, error: 'empty' };
    var m = /^(\d+)([A-Za-z]{0,4})$/.exec(text);
    if (!m) return { ok: false, error: 'Only digits and an optional suffix (K M B T Q, a-z) are allowed.' };
    var digits = m[1];
    var suffix = m[2];

    var candidates = [];
    if (!suffix) {
      candidates.push({ exponent: 0, suffix: '', kind: 'plain' });
    } else if (SHORT[suffix] !== undefined) {
      candidates.push({ exponent: SHORT[suffix], suffix: suffix, kind: 'short' });
    } else {
      var lower = suffix.toLowerCase();
      if (!/^[a-z]{1,4}$/.test(lower)) {
        return { ok: false, error: 'Unknown suffix "' + suffix + '".' };
      }
      candidates.push({ exponent: 18 + 3 * letterIndex(lower), suffix: lower, kind: 'letter' });
      if (lower.length === 1 && SHORT[lower.toUpperCase()] !== undefined) {
        candidates.push({
          exponent: SHORT[lower.toUpperCase()],
          suffix: lower.toUpperCase(),
          kind: 'short'
        });
      }
    }

    var base = BigInt(digits);
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      c.value = base * pow10(c.exponent);
      c.log2 = log2f(c.value);
    }
    var primary = candidates[0];
    return {
      ok: true,
      text: text,
      digits: digits,
      suffix: suffix,
      exponent: primary.exponent,
      value: primary.value,
      candidates: candidates,
      ambiguous: candidates.length > 1
    };
  }

  /** Pick the candidate closest (in log2 space) to a context value. */
  function resolveWithContext(token, contextLog2) {
    if (!token || !token.ok) return null;
    var best = token.candidates[0];
    if (token.candidates.length > 1 && isFinite(contextLog2)) {
      var bestD = Infinity;
      token.candidates.forEach(function (c) {
        var d = Math.abs(c.log2 - contextLog2);
        if (d < bestD) { bestD = d; best = c; }
      });
    }
    return best;
  }

  /**
   * Snap a display value to the tile it represents.
   * The printed value covers [value, value + 10^exponent); the game truncates,
   * so the true tile is the unique power of two in that window.
   */
  function snapToTile(value, exponent) {
    var lo = BigInt(value);
    if (lo <= ZERO) return { n: 0, tile: ONE, inRange: lo === ONE };
    var hi = lo + pow10(exponent || 0);
    var n0 = floorLog2(lo);
    for (var n = n0 - 1; n <= n0 + 2; n++) {
      if (n < 0) continue;
      var p = pow2(n);
      if (p >= lo && p < hi) return { n: n, tile: p, inRange: true };
    }
    var nearest = Math.round(log2f(lo));
    return { n: nearest, tile: pow2(nearest), inRange: false };
  }

  /* ------------------------------------------------------------------ */
  /* tile math                                                           */
  /* ------------------------------------------------------------------ */

  /**
   * Cost to build tile 2^n from 2-blocks.
   * blocks  = 2^(n-1)
   * merges  = 2^(n-1) - 1
   * score   = (n - 1) * 2^n   (one full level contributes 2^n)
   */
  function buildCost(n, scoreMultiplier) {
    if (!(n >= 1)) return { blocks: ZERO, merges: ZERO, score: ZERO };
    var mult = BigInt(scoreMultiplier || 1);
    var blocks = pow2(n - 1);
    var merges = blocks - ONE;
    var score = BigInt(n - 1) * pow2(n) * mult;
    return { blocks: blocks, merges: merges, score: score };
  }

  /** Merges needed at each level to build 2^n. */
  function mergeLevels(n) {
    var out = [];
    for (var k = 1; k <= n - 1; k++) {
      out.push({ from: k, to: k + 1, count: pow2(n - k - 1) });
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* board model                                                         */
  /* ------------------------------------------------------------------ */

  /**
   * Parse a board string: columns separated by "|" or newlines, tiles inside a
   * column separated by spaces or commas. Order is top -> bottom.
   */
  function parseBoard(text, opts) {
    opts = opts || {};
    var errors = [];
    var columns = [];
    var rawColumns = String(text == null ? '' : text)
      .split(/\r?\n|\|/)
      .map(function (s) { return s.trim(); });
    // A newline may be used purely as a column separator; keep empty columns
    // only when they came from "|" so "a\nb" makes two columns.
    rawColumns.forEach(function (colText, ci) {
      var tokens = colText.split(/[\s,]+/).filter(Boolean);
      var col = [];
      tokens.forEach(function (tok) {
        var t = parseToken(tok);
        if (!t.ok) { errors.push({ column: ci, token: tok, error: t.error }); return; }
        var cand = opts.contextLog2
          ? resolveWithContext(t, opts.contextLog2)
          : t.candidates[0];
        var snap = snapToTile(cand.value, cand.exponent);
        col.push({
          raw: tok,
          suffix: cand.suffix,
          displayValue: cand.value,
          exponent: cand.exponent,
          tile: snap.tile,
          n: snap.n,
          exact: snap.inRange,
          ambiguous: t.ambiguous
        });
      });
      columns.push(col);
    });
    // Drop a trailing empty column produced by a trailing newline.
    while (columns.length && columns[columns.length - 1].length === 0 &&
           rawColumns[columns.length - 1] === '') {
      columns.pop();
    }
    return { columns: columns, errors: errors };
  }

  /** Count adjacent equal neighbours (each pair merges once). */
  function immediateMerges(columns) {
    var pairs = [];
    columns.forEach(function (col, ci) {
      var runStart = 0;
      for (var i = 1; i <= col.length; i++) {
        var same = i < col.length && col[i].n === col[i - 1].n;
        if (!same) {
          var runLen = i - runStart;
          if (runLen > 1) {
            for (var k = 0; k + 1 < runLen; k += 2) {
              pairs.push({ column: ci, top: runStart + k, bottom: runStart + k + 1, n: col[runStart + k].n });
            }
          }
          runStart = i;
        }
      }
    });
    return pairs;
  }

  function analyzeBoard(columns) {
    var tiles = [];
    columns.forEach(function (col) { col.forEach(function (t) { tiles.push(t); }); });
    var total = ZERO;
    var highest = ZERO;
    tiles.forEach(function (t) {
      total += t.tile;
      if (t.tile > highest) highest = t.tile;
    });
    var count = tiles.length;
    var lg = total > ZERO ? log2f(total) : 0;
    var n = total > ZERO ? floorLog2(total) : 0;
    var frac = total > ZERO ? lg - n : 0;
    var nextN = n + 1;
    var nextTile = pow2(nextN);
    var shortfall = total > ZERO ? (nextTile > total ? nextTile - total : ZERO) : ZERO;
    var merges = immediateMerges(columns);
    var theoretical = total > ZERO ? count - popcount(total) : 0;

    var columnStats = columns.map(function (col, ci) {
      var sum = ZERO;
      col.forEach(function (t) { sum += t.tile; });
      return {
        index: ci,
        count: col.length,
        sum: sum,
        top: col.length ? col[0] : null,
        bottom: col.length ? col[col.length - 1] : null
      };
    });

    return {
      tiles: tiles,
      count: count,
      columns: columnStats,
      total: total,
      highest: highest,
      highestN: highest > ZERO ? floorLog2(highest) : 0,
      log2: lg,
      n: n,
      progressToNext: total > ZERO ? Math.pow(2, frac - 1) : 0,
      nextN: nextN,
      nextTile: nextTile,
      shortfall: shortfall,
      immediateMerges: merges,
      immediateCount: merges.length,
      theoreticalMerges: theoretical
    };
  }

  /* ------------------------------------------------------------------ */
  /* drop simulation                                                     */
  /* ------------------------------------------------------------------ */

  /**
   * Drop a block into a column. The new block attaches *below* the current
   * bottom tile and merges upward through the column.
   * col: array of BigInt tile values, top -> bottom.
   */
  function simulateDrop(col, value) {
    var arr = col.slice();
    var x = BigInt(value);
    arr.push(x);
    var steps = [];
    var i = arr.length - 1;
    while (i >= 1 && arr[i] === arr[i - 1]) {
      var a = arr[i - 1], b = arr[i], r = a + b;
      steps.push({ a: a, b: b, result: r, at: i - 1 });
      arr.splice(i - 1, 2, r);
      i -= 1;
    }
    var score = ZERO;
    steps.forEach(function (s) { score += s.result; });
    return { column: arr, steps: steps, score: score, chain: steps.length };
  }

  /** Rank every (column, value) drop. */
  function rankDrops(columns, values) {
    var out = [];
    columns.forEach(function (col, ci) {
      var nums = col.map(function (t) { return t.tile; });
      values.forEach(function (v) {
        var r = simulateDrop(nums, v);
        out.push({
          column: ci,
          value: BigInt(v),
          chain: r.chain,
          score: r.score,
          result: r.column,
          steps: r.steps,
          height: col.length + 1 - r.chain
        });
      });
    });
    out.sort(function (a, b) {
      if (b.chain !== a.chain) return b.chain - a.chain;
      var at = a.result.length ? a.result[a.result.length - 1] : ZERO;
      var bt = b.result.length ? b.result[b.result.length - 1] : ZERO;
      if (bt !== at) return bt > at ? 1 : -1;
      return a.height - b.height;
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* human-facing summaries                                              */
  /* ------------------------------------------------------------------ */

  function describeToken(token, scoreMultiplier) {
    var c = token.candidates[0];
    var snap = snapToTile(c.value, c.exponent);
    var exactTile = snap.inRange && snap.tile === c.value;
    var cost = snap.n >= 1 ? buildCost(snap.n, scoreMultiplier) : null;
    return {
      token: token,
      value: c.value,
      suffix: c.suffix,
      exponent: c.exponent,
      grouped: groupDigits(c.value),
      display: toSuffix(c.value),
      log2: log2f(c.value),
      n: snap.n,
      tile: snap.tile,
      tileDisplay: toSuffix(snap.tile),
      exactTile: exactTile,
      inWindow: snap.inRange,
      below: pow2(Math.max(0, snap.n)),
      above: pow2(snap.n + 1),
      cost: cost,
      ambiguous: token.ambiguous
    };
  }

  function correctCase(token) {
    if (!token || !token.ok) return token;
    return token;
  }

  /* ------------------------------------------------------------------ */
  /* reference ladder                                                    */
  /* ------------------------------------------------------------------ */

  var MAX_EXPONENT = 100000;
  var LOG2_10 = Math.log2(10);

  function ladder(maxN) {
    var rows = [];
    var top = Math.max(1, Math.min(MAX_EXPONENT, maxN || 330));
    for (var n = 1; n <= top; n++) {
      var v = pow2(n);
      rows.push({ n: n, value: v, display: toSuffix(v) });
    }
    return rows;
  }

  /** Rows for exponents start..end inclusive, computed on demand. */
  function ladderPage(start, end) {
    var a = Math.max(1, Math.min(MAX_EXPONENT, Math.floor(Number(start) || 1)));
    var b = Math.max(a, Math.min(MAX_EXPONENT, Math.floor(Number(end) || a)));
    var rows = [];
    for (var n = a; n <= b; n++) {
      var v = pow2(n);
      rows.push({ n: n, value: v, display: toSuffix(v) });
    }
    return rows;
  }

  /**
   * First tile exponent n whose printed suffix is `suf` (K M B T Q, or a
   * letter group a..z, aa..zz, aaa...). The first tile showing 10^e is
   * 2^ceil(e * log2(10)): K -> 2^10, aa -> 2^319, zz -> 2^7046.
   */
  function firstTileForSuffix(suf) {
    var exp = exponentForSuffix(String(suf == null ? '' : suf).trim());
    if (exp === null) return null;
    var n = Math.ceil(exp * LOG2_10 - 1e-9);
    if (n < 1) n = 1;
    return n > MAX_EXPONENT ? null : n;
  }

  return {
    // constants
    SHORT: SHORT,
    // big-number helpers
    pow2: pow2,
    pow10: pow10,
    log2f: log2f,
    floorLog2: floorLog2,
    bitLength: bitLength,
    popcount: popcount,
    groupDigits: groupDigits,
    // suffix ladder
    letterIndex: letterIndex,
    lettersFor: lettersFor,
    suffixForExponent: suffixForExponent,
    exponentForSuffix: exponentForSuffix,
    toSuffix: toSuffix,
    // parsing
    parseToken: parseToken,
    resolveWithContext: resolveWithContext,
    snapToTile: snapToTile,
    // tile math
    buildCost: buildCost,
    mergeLevels: mergeLevels,
    // board
    parseBoard: parseBoard,
    analyzeBoard: analyzeBoard,
    immediateMerges: immediateMerges,
    simulateDrop: simulateDrop,
    rankDrops: rankDrops,
    // summaries / reference
    describeToken: describeToken,
    correctCase: correctCase,
    ladder: ladder,
    ladderPage: ladderPage,
    firstTileForSuffix: firstTileForSuffix,
    MAX_EXPONENT: MAX_EXPONENT
  };
}));
