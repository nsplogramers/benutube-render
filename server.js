'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const api = require('./youtube');

const PORT = Number(process.env.PORT) || 10000;
const PASSWORD = process.env.APP_PASSWORD || '';
const BODY_LIMIT = 64 * 1024;

function loadAsset(file, type) {
  const body = fs.readFileSync(path.join(__dirname, 'public', file));
  return { body, gzip: zlib.gzipSync(body), type };
}

const assets = {
  '/': loadAsset('index.html', 'text/html; charset=utf-8'),
  '/bridge.js': loadAsset('bridge.js', 'text/javascript; charset=utf-8')
};

function acceptsGzip(req) {
  return /\bgzip\b/.test(req.headers['accept-encoding'] || '');
}

function send(res, status, headers, body) {
  res.writeHead(status, Object.assign({ 'X-Content-Type-Options': 'nosniff' }, headers));
  res.end(body);
}

function sendJson(req, res, status, value) {
  let body = Buffer.from(JSON.stringify(value));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (body.length > 1024 && acceptsGzip(req)) {
    body = zlib.gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
  }
  send(res, status, headers, body);
}

function digest(text) {
  return crypto.createHash('sha256').update(text).digest();
}

function authorized(req) {
  if (!PASSWORD) return true;
  const match = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!match) return false;
  const decoded = Buffer.from(match[1], 'base64').toString();
  const password = decoded.slice(decoded.indexOf(':') + 1);
  return crypto.timingSafeEqual(digest(password), digest(PASSWORD));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', chunk => {
      if (failed) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        failed = true;
        reject(Object.assign(new Error('リクエストが大きすぎます'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks).toString());
    });
    req.on('error', err => {
      if (!failed) reject(err);
    });
  });
}

async function handleApi(req, res, name) {
  if (req.method !== 'POST') return sendJson(req, res, 405, { error: 'POSTのみ対応しています' });
  if (!Object.hasOwn(api, name)) return sendJson(req, res, 404, { error: '存在しないAPIです' });
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return sendJson(req, res, 415, { error: 'JSONのみ対応しています' });

  let args;
  try {
    args = JSON.parse(await readBody(req));
  } catch (error) {
    return sendJson(req, res, error.status || 400, { error: error.status ? error.message : 'JSONが不正です' });
  }
  if (!Array.isArray(args)) return sendJson(req, res, 400, { error: '引数が不正です' });

  try {
    sendJson(req, res, 200, await api[name](...args));
  } catch (error) {
    console.error(name, error);
    sendJson(req, res, 500, { error: 'サーバー処理に失敗しました' });
  }
}

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  if (pathname === '/healthz') {
    return send(res, 200, { 'Content-Type': 'text/plain' }, req.method === 'HEAD' ? undefined : 'ok');
  }
  if (!authorized(req)) return send(res, 401, { 'WWW-Authenticate': 'Basic realm="BENUTUBE", charset="UTF-8"' }, 'Unauthorized');
  if (pathname.startsWith('/api/')) return handleApi(req, res, pathname.slice(5));

  const asset = Object.hasOwn(assets, pathname) ? assets[pathname] : null;
  if (!asset) return send(res, 404, { 'Content-Type': 'text/plain' }, 'Not Found');
  const headers = { 'Content-Type': asset.type, 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' };
  if (acceptsGzip(req)) {
    headers['Content-Encoding'] = 'gzip';
    return send(res, 200, headers, asset.gzip);
  }
  send(res, 200, headers, asset.body);
});

server.listen(PORT, '0.0.0.0', () => console.log('BENUTUBE listening on ' + PORT));
