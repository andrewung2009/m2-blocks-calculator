'use strict';
/* Responsive check: no horizontal page overflow at the reference widths, fonts load. */
const { chromium } = require('playwright-core');
const assert = require('assert');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const URL = process.env.APP_URL || 'http://localhost:8099/';

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL, { waitUntil: 'networkidle' });

  let pass = 0, fail = 0;
  const test = async (name, fn) => {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
  };

  await test('Instrument Sans and JetBrains Mono load', async () => {
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        sans: document.fonts.check('600 20px "Instrument Sans"'),
        mono: document.fonts.check('500 20px "JetBrains Mono"'),
        h1: getComputedStyle(document.querySelector('h1')).fontFamily
      };
    });
    assert.ok(fonts.sans, JSON.stringify(fonts));
    assert.ok(fonts.mono, JSON.stringify(fonts));
    assert.ok(/Instrument Sans/.test(fonts.h1), fonts.h1);
  });

  for (const width of [1440, 1024, 820, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const tab of ['value', 'target', 'board', 'shot', 'ladder', 'ref']) {
      await page.click('[data-tab="' + tab + '"]');
      await page.waitForTimeout(180);
      const over = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        win: window.innerWidth,
        active: document.querySelector('.tab.active').dataset.tab
      }));
      await test(width + 'px · ' + tab + ' has no page overflow', async () => {
        assert.strictEqual(over.active, tab);
        assert.ok(over.doc <= over.win + 1, 'scrollWidth ' + over.doc + ' > ' + over.win);
      });
    }
  }

  await test('no page errors', async () => assert.deepStrictEqual(errors, []));
  console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
