'use strict';
/* Offline/PWA test: service worker, cache, reload offline, OCR offline. */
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
  const context = await browser.newContext({ viewport: { width: 1000, height: 1400 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  let pass = 0, fail = 0;
  const test = async (name, fn) => {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
  };

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelector('#swTag').hidden, null, { timeout: 15000 });

  console.log('\nservice worker');
  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return {
      active: !!(reg && reg.active),
      script: reg && reg.active ? reg.active.scriptURL : null,
      controller: !!navigator.serviceWorker.controller
    };
  });
  console.log('       ' + JSON.stringify(sw));
  await test('service worker is active and controls the page', async () => {
    assert.ok(sw.active);
    assert.ok(sw.controller);
    assert.ok(/sw\.js$/.test(sw.script || ''), 'script: ' + sw.script);
  });
  await test('header shows the offline-ready badge', async () => {
    const tag = await page.evaluate(() => {
      const el = document.querySelector('#swTag');
      return { hidden: el.hidden, text: el.textContent };
    });
    assert.strictEqual(tag.hidden, false);
    assert.ok(/offline/i.test(tag.text), tag.text);
  });
  await test('manifest is linked, valid and installable', async () => {
    const m = await page.evaluate(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link) return null;
      const res = await fetch(link.href);
      return res.ok ? res.json() : null;
    });
    assert.ok(m, 'manifest not readable');
    assert.strictEqual(m.name, 'M2 Blocks Calculator');
    assert.strictEqual(m.display, 'standalone');
    assert.ok(m.icons.length >= 3);
    assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  });

  const caches = await page.evaluate(async () => {
    const out = {};
    for (const key of await window.caches.keys()) {
      const cache = await window.caches.open(key);
      out[key] = (await cache.keys()).map((r) => new URL(r.url).pathname);
    }
    return out;
  });
  const all = Object.values(caches).flat();
  console.log('       caches: ' + Object.keys(caches).map((k) => k + ' (' + caches[k].length + ')').join(', '));
  await test('precache holds the shell and the full OCR bundle', async () => {
    const need = [
      'index.html', 'engine.js', 'ocr.js', 'manifest.webmanifest', 'sample.jpeg',
      'vendor/tesseract.min.js', 'vendor/worker.min.js',
      'vendor/tesseract-core-simd-lstm.wasm.js', 'vendor/tesseract-core-simd-lstm.wasm',
      'vendor/tesseract-core-lstm.wasm.js', 'vendor/tesseract-core-lstm.wasm',
      'vendor/eng.traineddata.gz',
      'icons/icon-192.png', 'icons/icon-512.png'
    ];
    const missing = need.filter((n) => !all.some((p) => p.endsWith('/' + n) || p === '/' + n));
    assert.deepStrictEqual(missing, [], 'missing from cache: ' + missing.join(', '));
  });

  console.log('\noffline');
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  await test('page reloads from cache while offline', async () => {
    assert.strictEqual(await page.title(), 'M2 Blocks Calculator');
    assert.ok(await page.evaluate(() => !!window.Engine && !!window.__APP__));
  });
  await test('board tab calculates offline', async () => {
    await page.click('[data-tab="board"]');
    await page.waitForTimeout(250);
    const txt = await page.textContent('#boardOut');
    assert.ok(txt.includes('3x'), 'board total missing offline: ' + txt.slice(0, 140));
    assert.ok(/1 theoretical merge/.test(txt));
  });
  await test('ladder jumps to zz offline', async () => {
    await page.click('[data-tab="ladder"]');
    await page.fill('#stepJump', 'zz');
    await page.click('#stepGo');
    await page.waitForTimeout(250);
    assert.strictEqual(await page.textContent('#stepTile'), '1zz');
  });
  await test('screenshot OCR reads all nine tiles offline', async () => {
    await page.click('[data-tab="shot"]');
    await page.click('#sampleShotBtn');
    await page.waitForFunction(() => window.__APP__ && window.__APP__.shot && window.__APP__.shot.grid, null, { timeout: 30000 });
    await page.click('#readBtn');
    await page.waitForFunction(() => /Read \d+ tile/.test(document.querySelector('#ocrStatus').textContent), null, { timeout: 120000 });
    const values = await page.evaluate(() => {
      const out = {};
      document.querySelectorAll('#miniGrid input').forEach((i) => {
        if (i.value) out[i.dataset.c + ',' + i.dataset.r] = i.value;
      });
      return out;
    });
    const expected = {
      '0,0': '62w', '1,0': '1x', '2,0': '3w', '3,0': '994w', '4,0': '31w',
      '0,1': '15w', '3,1': '62w', '4,1': '7w', '3,2': '1w'
    };
    assert.deepStrictEqual(values, expected);
  });

  await context.setOffline(false);
  console.log('\nconsole');
  errors.forEach((e) => console.log('  ' + e));
  await test('no page errors', async () => assert.deepStrictEqual(errors, []));

  console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
