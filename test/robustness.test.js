'use strict';
/* OCR robustness: scaled screenshot + cropped board + manual edit. */
const { chromium } = require('playwright-core');
const assert = require('assert');
const path = require('path');

const CHROME = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const APP = process.env.APP_URL || 'http://localhost:8099/';
const EXPECTED = {
  '0,0': '62w', '1,0': '1x', '2,0': '3w', '3,0': '994w', '4,0': '31w',
  '0,1': '15w', '3,1': '62w', '4,1': '7w', '3,2': '1w'
};

async function readBoard(page) {
  await page.click('[data-tab="shot"]');
  await page.click('#readBtn');
  await page.waitForFunction(() => /Read \d+ tile/.test(document.querySelector('#ocrStatus').textContent), null, { timeout: 180000 });
  return page.evaluate(() => {
    const out = {};
    document.querySelectorAll('#miniGrid input').forEach((i) => {
      if (i.value) out[i.dataset.c + ',' + i.dataset.r] = i.value;
    });
    return out;
  });
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  let pass = 0, fail = 0;
  const test = async (name, fn) => {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
  };

  async function loadImage(file) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(APP, { waitUntil: 'networkidle' });
    await page.click('[data-tab="shot"]');
    await page.setInputFiles('#shotFile', path.resolve(file));
    await page.waitForFunction(() => window.__APP__ && window.__APP__.shot && window.__APP__.shot.grid, null, { timeout: 20000 });
    return { page, errors };
  }

  for (const [label, file, expected] of [
    ['scaled 1080x2400', 'test/sample-large.png', EXPECTED],
    ['cropped board 700x1010', 'test/sample-crop.png', EXPECTED],
    ['brown crowned tile', 'test/sample-brown.png', Object.assign({}, EXPECTED, { '1,0': '121v' })],
    ['j/k board with crowned tile', 'test/sample-jk.png', {
      '0,0': '1k', '1,0': '182j', '2,0': '93k', '3,0': '22j', '4,0': '2k'
    }],
    ['sparse columns (1 and 4 only)', 'test/sample-sparse.png', {
      '1,0': '1x', '4,0': '31w', '4,1': '7w'
    }],
    ['low resolution 360x800', 'test/sample-lowres.png', EXPECTED]
  ]) {
    const { page, errors } = await loadImage(file);
    console.log('\n' + label);
    const grid = await page.evaluate(() => {
      const g = window.__APP__.shot.grid;
      return { cols: g.cols, rows: g.rows, x: Math.round(g.x), y: Math.round(g.y), w: Math.round(g.w), h: Math.round(g.h), detected: g.detected };
    });
    console.log('       grid:', JSON.stringify(grid));
    await test('finds 5 columns', async () => assert.strictEqual(grid.cols, 5));
    await test('finds 7 rows', async () => assert.strictEqual(grid.rows, 7));
    const values = await readBoard(page);
    console.log('       tiles:', JSON.stringify(values));
    await test('reads every tile', async () => {
      const problems = [];
      for (const [k, v] of Object.entries(expected)) {
        if (values[k] !== v) problems.push(k + ': ' + (values[k] || 'missing') + ' != ' + v);
      }
      assert.deepStrictEqual(problems, [], problems.join('; '));
    });
    await test('does not invent empty cells', async () => {
      assert.deepStrictEqual(Object.keys(values).sort(), Object.keys(expected).sort(), JSON.stringify(values));
    });
    await test('no page errors', async () => assert.deepStrictEqual(errors, []));
    await page.close();
  }

  /* manual edit + invalid value */
  const { page } = await loadImage('test/sample-crop.png');
  console.log('\nmanual editing');
  await page.click('#readBtn');
  await page.waitForFunction(() => /Read \d+ tile/.test(document.querySelector('#ocrStatus').textContent), null, { timeout: 180000 });
  await page.fill('#miniGrid input[data-r="3"][data-c="0"]', '2w');
  await page.fill('#miniGrid input[data-r="4"][data-c="0"]', 'not-a-value');
  await page.click('#sendBtn');
  const invalid = await page.evaluate(() => {
    const input = document.querySelector('#miniGrid input[data-r="4"][data-c="0"]');
    return { cls: input.className, focused: document.activeElement === input, board: document.querySelector('#boardInput').value };
  });
  await test('invalid cell is rejected and focused', async () => {
    assert.ok(invalid.cls.includes('fail'));
    assert.strictEqual(invalid.focused, true);
  });
  await page.fill('#miniGrid input[data-r="4"][data-c="0"]', '2w');
  await page.click('#sendBtn');
  const board = await page.inputValue('#boardInput');
  await test('manual edit reaches the board', async () => {
    assert.ok(board.includes('2w 2w'), 'board was ' + board);
  });
  await test('manual 2w pair merges in analysis', async () => {
    const txt = await page.textContent('#boardOut');
    assert.ok(/1 immediate merge/.test(txt), 'expected one merge');
  });
  await page.close();

  /* value tab edge cases */
  console.log('\nedge cases');
  const p2 = await browser.newPage();
  await p2.goto(APP, { waitUntil: 'networkidle' });
  for (const [v, want] of [['999z', '999z'], ['1aa', '1aa'], ['1ab', '1ab'], ['2^10', null], ['hello', null], ['0', '0']]) {
    await p2.fill('#valueInput', v);
    await p2.waitForTimeout(80);
    const txt = await p2.textContent('#valueOut');
    if (want) await test('value ' + v + ' renders ' + want, async () => assert.ok(txt.includes(want), txt.slice(0, 80)));
    else await test('value ' + v + ' reports an error', async () => assert.ok(/bad|Only|Unknown|suffix/i.test(txt), txt.slice(0, 80)));
  }
  await p2.close();

  console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
