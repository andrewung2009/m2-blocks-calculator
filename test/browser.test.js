'use strict';
/* End-to-end browser test with the system Chrome. */
const { chromium } = require('playwright-core');
const assert = require('assert');

const CHROME = process.env.CHROME_PATH ||
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const URL = process.env.APP_URL || 'http://localhost:8099/';

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 1500 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  let pass = 0, fail = 0;
  const test = async (name, fn) => {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
  };

  await page.goto(URL + '?test=1', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__SELFTEST__, null, { timeout: 30000 });

  console.log('\nself test');
  const st = await page.evaluate(() => window.__SELFTEST__);
  await test('page self test all green', async () => {
    assert.strictEqual(st.failed, 0, JSON.stringify(st.checks.filter(c => !c.pass), null, 2));
  });

  console.log('\nvalue tab');
  await page.fill('#valueInput', '62w');
  await page.waitForTimeout(120);
  await test('62w shows 62w and 2^285.00', async () => {
    const txt = await page.textContent('#valueOut');
    assert.ok(txt.includes('62w'), 'display missing');
    assert.ok(txt.includes('2^285.00') || txt.includes('285.00'), 'power missing: ' + txt.slice(0, 200));
  });
  await test('62w build cost starts at 2^284', async () => {
    const txt = await page.innerHTML('#valueOut');
    assert.ok(txt.includes('<sup>284</sup>'), 'blocks missing');
  });
  await page.fill('#valueInput', '24a');
  await page.waitForTimeout(120);
  await test('24a shows 2^64.38 and snaps to 18a', async () => {
    const txt = await page.textContent('#valueOut');
    assert.ok(txt.includes('64.38'), 'log2 missing');
    assert.ok(txt.includes('18a'), 'nearest tile missing');
  });
  await page.fill('#valueInput', '1x');
  await page.waitForTimeout(120);
  await test('1x shows 2^290.00', async () => {
    const txt = await page.innerHTML('#valueOut');
    assert.ok(txt.includes('290.00'), 'power missing');
  });

  console.log('\ntarget tab');
  await page.click('[data-tab="target"]');
  await page.fill('#targetInput', '1a');
  await page.waitForTimeout(120);
  await test('1a targets 2^60', async () => {
    const txt = await page.innerHTML('#targetOut');
    assert.ok(txt.includes('<sup>60</sup>'), 'target power missing: ' + txt.slice(0, 160));
  });
  await test('1a costs 2^59 blocks', async () => {
    const txt = await page.innerHTML('#targetOut');
    assert.ok(txt.includes('<sup>59</sup>'), 'block count missing');
  });

  console.log('\nboard tab');
  await page.click('[data-tab="board"]');
  await page.fill('#boardInput', '62w 15w | 1x | 3w | 994w 62w 1w | 31w 7w');
  await page.click('#analyzeBtn');
  await page.waitForTimeout(250);
  await test('board total is 3x', async () => {
    const txt = await page.textContent('#boardOut');
    assert.ok(txt.includes('3x'), 'total missing: ' + txt.slice(0, 300));
  });
  await test('board shows 0 immediate and 1 theoretical merge', async () => {
    const txt = await page.textContent('#boardOut');
    assert.ok(/0 immediate merges?/.test(txt), 'immediate count missing');
    assert.ok(/1 theoretical merge/.test(txt), 'theoretical count missing');
  });
  await test('board progress is 79.6%', async () => {
    const txt = await page.textContent('#boardOut');
    assert.ok(txt.includes('79.6%'), 'progress missing');
  });
  await test('drop simulator chains', async () => {
    await page.selectOption('#dropCol', '1');
    await page.fill('#dropValue', '15w');
    await page.waitForTimeout(120);
    const txt = await page.textContent('#dropOut');
    assert.ok(/15w \+ 15w = 31w/.test(txt), 'merge trace missing: ' + txt.slice(0, 200));
  });
  await test('drop simulator on 15w column shows one merge', async () => {
    const txt = await page.textContent('#dropOut');
    assert.ok(/1 merge/.test(txt), 'merge count missing');
  });

  console.log('\nscreenshot tab');
  await page.click('[data-tab="shot"]');
  await page.click('#sampleShotBtn');
  await page.waitForFunction(() => window.__APP__ && window.__APP__.shot && window.__APP__.shot.grid, null, { timeout: 20000 });
  const grid = await page.evaluate(() => {
    const g = window.__APP__.shot.grid;
    return { x: Math.round(g.x), y: Math.round(g.y), w: Math.round(g.w), h: Math.round(g.h), cols: g.cols, rows: g.rows, detected: g.detected };
  });
  console.log('       detected grid:', JSON.stringify(grid));
  await test('grid detection finds 5x7 board', async () => {
    assert.strictEqual(grid.cols, 5);
    assert.strictEqual(grid.rows, 7);
    assert.strictEqual(grid.detected, true);
    assert.ok(grid.x > 5 && grid.x < 40, 'x=' + grid.x);
    assert.ok(grid.y > 160 && grid.y < 200, 'y=' + grid.y);
    assert.ok(grid.w > 660 && grid.w < 700, 'w=' + grid.w);
  });

  await page.click('#readBtn');
  await page.waitForFunction(() => /Read \d+ tile/.test(document.querySelector('#ocrStatus').textContent), null, { timeout: 120000 });
  const status = await page.textContent('#ocrStatus');
  console.log('       ' + status);

  const values = await page.evaluate(() => {
    const out = {};
    document.querySelectorAll('#miniGrid input').forEach((i) => {
      if (i.value) out[i.dataset.c + ',' + i.dataset.r] = { v: i.value, cls: i.className };
    });
    return out;
  });
  console.log('       read tiles:', JSON.stringify(values));

  const expected = {
    '0,0': '62w', '1,0': '1x', '2,0': '3w', '3,0': '994w', '4,0': '31w',
    '0,1': '15w', '3,1': '62w', '4,1': '7w', '3,2': '1w'
  };
  await test('OCR reads every tile value', async () => {
    const problems = [];
    for (const [k, v] of Object.entries(expected)) {
      if (!values[k]) problems.push(k + ': missing (expected ' + v + ')');
      else if (values[k].v !== v) problems.push(k + ': ' + values[k].v + ' != ' + v);
    }
    assert.deepStrictEqual(problems, [], problems.join('\n       '));
  });
  await test('OCR does not invent empty cells', async () => {
    assert.strictEqual(Object.keys(values).length, Object.keys(expected).length,
      'detected ' + Object.keys(values).length + ' cells: ' + JSON.stringify(Object.keys(values)));
  });
  await test('OCR marks no cell red', async () => {
    const reds = Object.entries(values).filter(([, x]) => x.cls.includes('fail'));
    assert.strictEqual(reds.length, 0, JSON.stringify(reds));
  });

  await page.click('#sendBtn');
  await page.waitForTimeout(300);
  await test('send to board fills the board input', async () => {
    const board = await page.inputValue('#boardInput');
    assert.strictEqual(board, '62w 15w | 1x | 3w | 994w 62w 1w | 31w 7w');
  });
  await test('board re-analysis works from OCR', async () => {
    const txt = await page.textContent('#boardOut');
    assert.ok(txt.includes('3x'), 'total missing after OCR');
    assert.ok(/1 theoretical merge/.test(txt), 'theoretical missing after OCR');
  });

  console.log('\nOCR helpers');
  const helpers = await page.evaluate(() => ({
    r1: window.OCR.bestRepair('3lw', 285, null, [245, 194, 78]),
    r2: window.OCR.bestRepair('121vl', 276, null, [168, 123, 74]),
    r3: window.OCR.bestRepair('182i', 157, null, [201, 210, 43]),
    p1: window.OCR.parseRaw('1k', 160).n,
    p2: window.OCR.parseRaw('1K', 10).n,
    p3: window.OCR.parseRaw('1k', 10).n,
    ed: window.OCR.editDistance('3lw', '31w')
  }));
  await test('repair matches OCR slips against real tile names', async () => {
    assert.strictEqual(helpers.r1.n, 284, JSON.stringify(helpers.r1));
    assert.strictEqual(helpers.r2.n, 276, JSON.stringify(helpers.r2));
    assert.strictEqual(helpers.r3.n, 157, JSON.stringify(helpers.r3));
    assert.strictEqual(helpers.ed, 1);
  });
  await test('suffix case resolves by board scale', async () => {
    assert.strictEqual(helpers.p1, 160);
    assert.strictEqual(helpers.p2, 10);
    assert.strictEqual(helpers.p3, 10);
  });

  console.log('\nladder tab');
  await page.click('[data-tab="ladder"]');
  await page.waitForTimeout(300);
  const stepState = () => page.evaluate(() => {
    const cur = document.querySelector('#ladderTable tr.tblRowCurrent');
    return {
      n: window.__APP__.ladder.n,
      tile: document.querySelector('#stepTile').textContent,
      before: document.querySelector('#baBefore').textContent.replace(/\s+/g, ' ').trim(),
      current: document.querySelector('#baCurrent').textContent.replace(/\s+/g, ' ').trim(),
      after: document.querySelector('#baAfter').textContent.replace(/\s+/g, ' ').trim(),
      pageInfo: document.querySelector('#pageInfo').textContent,
      currentRow: cur ? cur.dataset.n : null,
      pos: document.querySelector('#stepPos').textContent
    };
  });
  let ls = await stepState();
  await test('ladder starts at 2 with no before tile', async () => {
    assert.strictEqual(ls.n, 1);
    assert.strictEqual(ls.tile, '2');
    assert.ok(ls.before.includes('base block'), ls.before);
    assert.ok(ls.after.includes('4'), ls.after);
  });
  await page.click('#stepNext');
  await page.waitForTimeout(120);
  ls = await stepState();
  await test('Next steps 2 -> 4 with merge equations', async () => {
    assert.strictEqual(ls.n, 2);
    assert.strictEqual(ls.tile, '4');
    assert.ok(ls.before.includes('2 + 2 = 4'), ls.before);
    assert.ok(ls.after.includes('4 + 4 = 8'), ls.after);
  });
  await page.click('#stepPrev');
  await page.waitForTimeout(100);
  ls = await stepState();
  await test('Prev steps back to 2', async () => assert.strictEqual(ls.n, 1));

  await page.click('#stepBtns button[data-step="10"]');
  await page.waitForTimeout(120);
  ls = await stepState();
  await test('+10 steps to 2^11 = 2K', async () => {
    assert.strictEqual(ls.n, 11);
    assert.strictEqual(ls.tile, '2K');
  });

  await page.fill('#stepJump', 'aa');
  await page.click('#stepGo');
  await page.waitForTimeout(180);
  ls = await stepState();
  await test('jump aa lands on 2^319 = 1aa', async () => {
    assert.strictEqual(ls.n, 319);
    assert.strictEqual(ls.tile, '1aa');
    assert.ok(ls.before.includes('533z'), ls.before.slice(0, 90));
    assert.ok(ls.after.includes('2aa'), ls.after.slice(0, 90));
    assert.strictEqual(ls.currentRow, '319');
  });

  await page.fill('#stepJump', 'zz');
  await page.click('#stepGo');
  await page.waitForTimeout(180);
  ls = await stepState();
  await test('jump zz lands on 2^7046 = 1zz with its row highlighted', async () => {
    assert.strictEqual(ls.n, 7046);
    assert.strictEqual(ls.tile, '1zz');
    assert.strictEqual(ls.currentRow, '7046');
    assert.ok(ls.pageInfo.includes('7,001–7,050'), ls.pageInfo);
  });
  await test('huge exact values expand on click', async () => {
    const cell = page.locator('#ladderTable td.exact[data-n="7046"]');
    assert.strictEqual(await cell.getAttribute('data-abbr'), '1');
    assert.ok((await cell.textContent()).includes('2,122 digits'));
    await cell.click();
    await page.waitForTimeout(120);
    assert.strictEqual(await cell.getAttribute('data-abbr'), '0');
    assert.ok((await cell.textContent()).length > 2000, 'expected full digits after click');
  });

  await page.fill('#stepJump', 'aaa');
  await page.click('#stepGo');
  await page.waitForTimeout(180);
  ls = await stepState();
  await test('jump aaa lands on 2^7056 = 1aaa', async () => {
    assert.strictEqual(ls.n, 7056);
    assert.strictEqual(ls.tile, '1aaa');
    assert.ok(ls.before.includes('584zz'), ls.before.slice(0, 90));
    assert.ok(ls.after.includes('2aaa'), ls.after.slice(0, 90));
  });

  await page.fill('#stepJump', '2^5000');
  await page.click('#stepGo');
  await page.waitForTimeout(180);
  ls = await stepState();
  await test('jump 2^5000 works', async () => {
    assert.strictEqual(ls.n, 5000);
    assert.strictEqual(ls.currentRow, '5000');
  });

  await page.click('#stepPower');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(120);
  ls = await stepState();
  await test('ArrowRight steps forward', async () => assert.strictEqual(ls.n, 5001));
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(120);
  ls = await stepState();
  await test('ArrowLeft steps back', async () => assert.strictEqual(ls.n, 5000));

  await page.click('#stepChips button:has-text("1zz")');
  await page.waitForTimeout(150);
  ls = await stepState();
  await test('chip 1zz jumps to 2^7046', async () => assert.strictEqual(ls.n, 7046));

  await page.fill('#stepJump', 'zzz');
  await page.click('#stepGo');
  await page.waitForTimeout(150);
  ls = await stepState();
  await test('out-of-range suffix is rejected and the step is unchanged', async () => {
    assert.strictEqual(ls.n, 7046);
    assert.ok((await page.textContent('#toast')).length > 0);
  });

  await page.evaluate(() => {
    const s = document.querySelector('#stepSlider');
    s.value = '7000';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(220);
  ls = await stepState();
  await test('slider scrub moves the stepper', async () => assert.strictEqual(ls.n, 7000));

  await page.fill('#stepJump', 'aa');
  await page.click('#stepGo');
  await page.waitForTimeout(150);
  await page.click('#pageNext');
  await page.waitForTimeout(100);
  const p1 = await page.textContent('#pageInfo');
  await test('Next page moves the table window', async () => assert.ok(p1.includes('351–400'), p1));
  await page.click('#pageHere');
  await page.waitForTimeout(100);
  const p2 = await page.textContent('#pageInfo');
  await test('Current tile returns to the stepper row', async () => assert.ok(p2.includes('301–350'), p2));

  await page.screenshot({ path: 'test/app.png', fullPage: false });
  await page.click('[data-tab="shot"]');
  await page.screenshot({ path: 'test/app-shot.png', fullPage: false });

  await page.click('[data-tab="ref"]');
  await page.screenshot({ path: 'test/app-ref.png', fullPage: false });

  console.log('\nconsole errors:');
  if (errors.length) errors.forEach((e) => console.log('  ' + e));
  else console.log('  none');
  await test('no page or console errors', async () => {
    assert.deepStrictEqual(errors, []);
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
