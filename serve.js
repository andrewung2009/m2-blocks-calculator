'use strict';
/*
 * Tiny static server for the M2 Blocks Calculator.
 * Tesseract.js needs http:// (workers + wasm + traineddata cannot be fetched
 * from file://), so the app ships with this 60-line server.
 *
 * Usage: node serve.js [port]
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const ROOT = __dirname;
const START = Number(process.argv[2] || process.env.PORT || 8099);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.traineddata': 'application/octet-stream',
  '.map': 'application/json; charset=utf-8'
};

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (pathname === '/') pathname = '/index.html';

  const file = path.resolve(ROOT, '.' + pathname);
  if (!file.startsWith(ROOT + path.sep) && file !== path.join(ROOT, 'index.html')) {
    return send(res, 403, 'Forbidden');
  }

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, 'Not found: ' + pathname);
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(file).pipe(res);
  });
});

function openBrowser(url) {
  const cmd = process.platform === 'win32'
    ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

let port = START;
let opened = false;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && port < START + 20) {
    port += 1;
    server.listen(port, '127.0.0.1');
  } else {
    console.error('Server error:', err.message);
    process.exit(1);
  }
});
server.on('listening', () => {
  const url = `http://localhost:${port}/`;
  console.log('');
  console.log('  M2 Blocks Calculator');
  console.log('  ' + url);
  console.log('  Press Ctrl+C to stop.');
  console.log('');
  if (!opened && process.argv.indexOf('--no-open') === -1) {
    opened = true;
    openBrowser(url);
  }
});
server.listen(port, '127.0.0.1');
