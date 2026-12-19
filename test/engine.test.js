'use strict';
/* Node test suite for engine.js — run: node test/engine.test.js */
const assert = require('assert');
const E = require('../engine.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}
function eq(a, b, msg) {
  const m = msg === undefined ? '' : msg;
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    assert.strictEqual(String(a), String(b), m);
  } else assert.deepStrictEqual(a, b, m);
}
function near(a, b, eps, msg) {
  assert.ok(Math.abs(a - b) <= eps, (msg || '') + ' expected ' + b + ' got ' + a);
}

console.log('\nsuffix ladder');

test('letterIndex a=0, z=25, aa=26, ab=27, ba=52', () => {
  eq(E.letterIndex('a'), 0);
  eq(E.letterIndex('z'), 25);
  eq(E.letterIndex('aa'), 26);
  eq(E.letterIndex('ab'), 27);
  eq(E.letterIndex('az'), 51);
  eq(E.letterIndex('ba'), 52);
});

test('lettersFor round-trips through letterIndex', () => {
  for (let i = 0; i < 60; i++) eq(E.letterIndex(E.lettersFor(i)), i, 'i=' + i);
});

test('suffix exponents K..Q, a,z,aa,ab', () => {
  eq(E.exponentForSuffix('K'), 3);
  eq(E.exponentForSuffix('M'), 6);
  eq(E.exponentForSuffix('B'), 9);
  eq(E.exponentForSuffix('T'), 12);
  eq(E.exponentForSuffix('Q'), 15);
  eq(E.exponentForSuffix('a'), 18);
  eq(E.exponentForSuffix('z'), 93);
  eq(E.exponentForSuffix('aa'), 96);
  eq(E.exponentForSuffix('ab'), 99);
});

test('toSuffix matches the game board', () => {
  eq(E.toSuffix(999n), '999');
  eq(E.toSuffix(1000n), '1K');
  eq(E.toSuffix(1024n), '1K');
  eq(E.toSuffix(E.pow2(280)), '1w');
  eq(E.toSuffix(E.pow2(281)), '3w');
  eq(E.toSuffix(E.pow2(282)), '7w');
  eq(E.toSuffix(E.pow2(283)), '15w');
  eq(E.toSuffix(E.pow2(284)), '31w');
  eq(E.toSuffix(E.pow2(285)), '62w');
  eq(E.toSuffix(E.pow2(289)), '994w');
  eq(E.toSuffix(E.pow2(290)), '1x');
  eq(E.toSuffix(E.pow2(309)), '1z');
  eq(E.toSuffix(E.pow2(319)), '1aa');
  eq(E.toSuffix(E.pow2(329)), '1ab');
});

test('999Q -> 1a boundary', () => {
  eq(E.toSuffix(999n * E.pow10(15)), '999Q');
  eq(E.toSuffix(1000n * E.pow10(15)), '1a');
  eq(E.pow10(18), 1000n * E.pow10(15));
});

console.log('\nparsing');

test('62w and 24a parse to the right magnitude', () => {
  const a = E.parseToken('62w');
  eq(a.ok, true);
  eq(a.value, 62n * E.pow10(84));
  const b = E.parseToken('24a');
  eq(b.value, 24n * E.pow10(18));
});

test('uppercase letters are the short units', () => {
  eq(E.parseToken('1K').value, 1000n);
  eq(E.parseToken('999Q').value, 999n * E.pow10(15));
  eq(E.parseToken('1T').value, E.pow10(12));
});

test('lowercase k is the ladder letter, with a short alternative', () => {
  const t = E.parseToken('1k');
  eq(t.value, E.pow10(48), 'primary is letter k');
  eq(t.ambiguous, true);
  eq(t.candidates.length, 2);
  eq(t.candidates[1].value, 1000n);
});

test('commas and spaces are tolerated', () => {
  eq(E.parseToken('12,397w').value, 12397n * E.pow10(84));
  eq(E.parseToken(' 62 w ').value, 62n * E.pow10(84));
  eq(E.parseToken('1 000').value, 1000n);
});

test('plain integers parse', () => {
  eq(E.parseToken('1024').value, 1024n);
  eq(E.parseToken('2').value, 2n);
});

test('garbage is rejected', () => {
  eq(E.parseToken('abc').ok, false);
  eq(E.parseToken('12$').ok, false);
  eq(E.parseToken('').ok, false);
});

test('resolveWithContext disambiguates k by board scale', () => {
  const t = E.parseToken('1k');
  eq(E.resolveWithContext(t, 10).value, 1000n);
  eq(E.resolveWithContext(t, 160).value, E.pow10(48));
});

console.log('\nsnapping to tiles');

test('every board tile snaps to its exact power of two', () => {
  const cases = [
    ['1w', 280], ['3w', 281], ['7w', 282], ['15w', 283],
    ['31w', 284], ['62w', 285], ['994w', 289], ['1x', 290]
  ];
  for (const [tok, n] of cases) {
    const t = E.parseToken(tok);
    const c = t.candidates[0];
    const s = E.snapToTile(c.value, c.exponent);
    eq(s.n, n, tok);
    eq(s.inRange, true, tok + ' should land in window');
    eq(s.tile, E.pow2(n), tok);
  }
});

test('24a snaps between 2^64 and 2^65', () => {
  const t = E.parseToken('24a');
  const s = E.snapToTile(t.value, t.exponent);
  eq(s.n, 64);
  eq(s.inRange, false);
});

test('plain non-tile 1000 snaps to 1024', () => {
  const s = E.snapToTile(1000n, 0);
  eq(s.tile, 1024n);
  eq(s.inRange, false);
});

console.log('\nlog and popcount');

test('log2f exact on powers of two', () => {
  for (const n of [1, 10, 53, 100, 280, 290, 1000]) {
    near(E.log2f(E.pow2(n)), n, 1e-9, '2^' + n);
  }
});

test('log2f of the sample total', () => {
  const total = 1631n * E.pow2(280);
  near(E.log2f(total), 290 + Math.log2(1631 / 1024), 1e-9);
});

test('popcount', () => {
  eq(E.popcount(0n), 0);
  eq(E.popcount(1n), 1);
  eq(E.popcount(7n), 3);
  eq(E.popcount(1631n), 8);
  eq(E.popcount(2048n), 1);
});

console.log('\nbuild cost');

test('buildCost(60) matches 1a', () => {
  const c = E.buildCost(60);
  eq(c.blocks, E.pow2(59));
  eq(c.merges, E.pow2(59) - 1n);
  eq(c.score, 59n * E.pow2(60));
});

test('mergeLevels(3) sums to 3 merges', () => {
  const levels = E.mergeLevels(3);
  eq(levels.map(l => Number(l.count)), [2, 1]);
  let sum = 0n;
  levels.forEach(l => sum += l.count);
  eq(sum, 3n);
});

test('buildCost score equals sum of merged values', () => {
  for (const n of [2, 3, 4, 10]) {
    const c = E.buildCost(n);
    let score = 0n;
    E.mergeLevels(n).forEach(l => { score += l.count * E.pow2(l.to); });
    eq(score, c.score, 'n=' + n);
  }
});

console.log('\nboard parsing and analysis');

const SAMPLE = '62w 15w | 1x | 3w | 994w 62w 1w | 31w 7w';
const sampleBoard = E.parseBoard(SAMPLE);
const sample = E.analyzeBoard(sampleBoard.columns);

test('sample parses to 5 columns / 9 tiles / no errors', () => {
  eq(sampleBoard.errors.length, 0);
  eq(sampleBoard.columns.length, 5);
  eq(sample.count, 9);
});

test('sample total, highest, log2', () => {
  eq(sample.total, 1631n * E.pow2(280));
  eq(sample.highest, E.pow2(290));
  eq(sample.n, 290);
});

test('sample has zero immediate merges but one theoretical', () => {
  eq(sample.immediateCount, 0);
  eq(sample.theoreticalMerges, 1);
});

test('sample progress to 2^291 is 79.64%', () => {
  near(sample.progressToNext * 100, 79.638, 0.01);
  eq(sample.nextN, 291);
});

test('sample shortfall is 417 * 2^280', () => {
  eq(sample.shortfall, 417n * E.pow2(280));
  eq(E.toSuffix(sample.shortfall), '810w');
});

test('newline-separated columns work too', () => {
  const b = E.parseBoard('62w 15w\n1x\n3w\n994w 62w 1w\n31w 7w');
  eq(b.columns.length, 5);
  eq(E.analyzeBoard(b.columns).total, sample.total);
});

test('bad tokens are reported, not silently dropped', () => {
  const b = E.parseBoard('2 4 hello | 8');
  eq(b.errors.length, 1);
  eq(b.columns[0].length, 2);
});

console.log('\ndrop simulation');

test('simple merge: [2,2] + 2 -> [2,4]', () => {
  const r = E.simulateDrop([2n, 2n], 2n);
  eq(r.column, [2n, 4n]);
  eq(r.chain, 1);
});

test('two-step chain: [8,8,4] + 4 -> [8,16]', () => {
  const r = E.simulateDrop([8n, 8n, 4n], 4n);
  eq(r.column, [8n, 16n]);
  eq(r.chain, 2);
});

test('three-step chain: [16,16,8,4] + 4 -> [16,32]', () => {
  const r = E.simulateDrop([16n, 16n, 8n, 4n], 4n);
  eq(r.column, [16n, 32n]);
  eq(r.chain, 3);
  eq(r.score, 8n + 16n + 32n);
});

test('no merge when values differ', () => {
  const r = E.simulateDrop([4n, 2n], 8n);
  eq(r.column, [4n, 2n, 8n]);
  eq(r.chain, 0);
});

test('real board: 62w below 1w does not merge', () => {
  const col = [E.pow2(289), E.pow2(285), E.pow2(280)];
  const r = E.simulateDrop(col, E.pow2(285));
  eq(r.chain, 0);
  eq(r.column.length, 4);
});

test('real board: dropping 15w into column 1 merges once', () => {
  const col = [E.pow2(285), E.pow2(283)];
  const r = E.simulateDrop(col, E.pow2(283));
  eq(r.chain, 1);
  eq(r.column[r.column.length - 1], E.pow2(284));
});

test('rankDrops prefers longer chains', () => {
  const cols = E.parseBoard('8 8 4 | 2').columns;
  const ranked = E.rankDrops(cols, [4n]);
  eq(ranked[0].column, 0);
  eq(ranked[0].chain, 2);
});

test('rankDrops is stable and covers every column', () => {
  const cols = E.parseBoard('2 | 4 | 8').columns;
  const ranked = E.rankDrops(cols, [2n, 4n]);
  eq(ranked.length, 6);
});

console.log('\nreference ladder');

test('ladder starts at 2 and has no gaps', () => {
  const rows = E.ladder(10);
  eq(rows[0].value, 2n);
  for (let i = 1; i < rows.length; i++) eq(rows[i].value, rows[i - 1].value * 2n);
  eq(rows[9].value, 1024n);
  eq(rows[9].display, '1K');
});

test('every ladder display parses back to the same or a neighbouring tile', () => {
  for (const row of E.ladder(60)) {
    const t = E.parseToken(row.display);
    const c = t.candidates[0];
    const s = E.snapToTile(c.value, c.exponent);
    eq(s.n, row.n, 'display ' + row.display + ' at 2^' + row.n);
  }
});

test('firstTileForSuffix lands on the first tile of each suffix', () => {
  const cases = [
    ['K', 10], ['M', 20], ['B', 30], ['T', 40], ['Q', 50],
    ['a', 60], ['z', 309], ['aa', 319], ['ab', 329], ['az', 569],
    ['ba', 579], ['zz', 7046], ['aaa', 7056]
  ];
  for (const [suf, n] of cases) {
    eq(E.firstTileForSuffix(suf), n, suf);
    const d = E.toSuffix(E.pow2(n));
    eq(d.charAt(0), '1', suf + ' display ' + d);
    eq(d.slice(-suf.length), suf, suf + ' display ' + d);
  }
});

test('suffix boundaries: zz ends at 7055, aaa starts at 7056', () => {
  eq(E.toSuffix(E.pow2(7055)).slice(-2), 'zz');
  eq(E.toSuffix(E.pow2(7056)), '1aaa');
  eq(E.toSuffix(E.pow2(318)).slice(-1), 'z');
  eq(E.toSuffix(E.pow2(319)), '1aa');
});

test('ladderPage starts at aa and walks 1aa, 2aa, 4aa, 8aa', () => {
  const rows = E.ladderPage(319, 322);
  eq(rows.length, 4);
  eq(rows.map(r => r.display), ['1aa', '2aa', '4aa', '8aa']);
});

test('ladderPage clamps to the maximum exponent', () => {
  eq(E.MAX_EXPONENT, 100000);
  const rows = E.ladderPage(99999, 100005);
  eq(rows.length, 2);
  eq(rows[1].n, 100000);
});

test('suffixes past the cap return null', () => {
  eq(E.firstTileForSuffix('zzz'), null);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed\n');
process.exit(failed ? 1 : 0);
