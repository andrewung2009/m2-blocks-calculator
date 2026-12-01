'use strict';
const { chromium } = require('playwright-core');
const path = require('path');
const CHROME = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  await page.goto('http://localhost:8099/', { waitUntil: 'networkidle' });
  await page.click('[data-tab="shot"]');
  await page.setInputFiles('#shotFile', path.resolve('test/sample-brown.png'));
  await page.waitForFunction(() => window.__APP__ && window.__APP__.shot && window.__APP__.shot.grid);
  await page.click('#readBtn');
  await page.waitForFunction(() => window.__APP__.shot.lastRead, null, { timeout: 180000 });
  const out = await page.evaluate(() => {
    const res = window.__APP__.shot.lastRead;
    return {
      values: (() => {
        const o = {};
        document.querySelectorAll('#miniGrid input').forEach((i) => { if (i.value) o[i.dataset.c + ',' + i.dataset.r] = i.value; });
        return o;
      })(),
      cells: res.cells.filter((c) => c.occupied).map((c) => ({
        col: c.col, row: c.row, raw: c.rawText, conf: c.confidence,
        parsed: c.parsed ? { text: c.parsed.text, n: c.parsed.n } : null, status: c.status
      }))
    };
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
