/*
 * M2 Blocks Calculator — service worker.
 *
 * Precaches the app shell and the whole OCR bundle so the site keeps working
 * with no network. Bump VERSION whenever a cached asset changes.
 *
 * Strategy:
 *   - navigation         network-first, fall back to the cached shell
 *   - vendor/, icons/    cache-first, refresh in the background? (immutable-ish; cache-first)
 *   - everything else    network-first, fall back to cache, update cache on success
 */
var VERSION = 'm2calc-v3';

var PRECACHE = [
  './',
  './index.html',
  './engine.js',
  './ocr.js',
  './manifest.webmanifest',
  './vendor/tesseract.min.js',
  './vendor/worker.min.js',
  './vendor/tesseract-core-lstm.wasm.js',
  './vendor/tesseract-core-lstm.wasm',
  './vendor/tesseract-core-simd-lstm.wasm.js',
  './vendor/tesseract-core-simd-lstm.wasm',
  './vendor/tesseract-core.wasm.js',
  './vendor/tesseract-core.wasm',
  './vendor/tesseract-core-simd.wasm.js',
  './vendor/tesseract-core-simd.wasm',
  './vendor/eng.traineddata.gz',
  './sample.jpeg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './fonts/instrument-sans-latin-wght-normal.woff2',
  './fonts/jetbrains-mono-latin-wght-normal.woff2'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(VERSION).then(function (cache) {
      return cache.addAll(PRECACHE);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === VERSION ? null : caches.delete(key);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function isImmutable(url) {
  return url.pathname.indexOf('/vendor/') !== -1 ||
         url.pathname.indexOf('/icons/') !== -1 ||
         /\/sample\.jpeg$/.test(url.pathname);
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(VERSION).then(function (cache) {
          cache.put('./index.html', copy);
        });
        return res;
      }).catch(function () {
        return caches.match('./index.html', { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('./');
        });
      })
    );
    return;
  }

  if (isImmutable(url)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(VERSION).then(function (cache) {
              cache.put(req, copy);
            });
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(VERSION).then(function (cache) {
          cache.put(req, copy);
        });
      }
      return res;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        return hit || Response.error();
      });
    })
  );
});
