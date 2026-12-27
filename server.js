'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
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

function isAllowedProxyHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'googlevideo.com' || h.endsWith('.googlevideo.com');
}

function rewriteM3u8(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/);
  return lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/gi, (_, raw) => {
        try {
          const abs = new URL(raw, baseUrl);
          if (abs.protocol === 'https:' && isAllowedProxyHost(abs.hostname)) {
            return 'URI="/proxy?url=' + encodeURIComponent(abs.href) + '"';
          }
        } catch (_) {}
        return 'URI="' + raw + '"';
      });
    }
    try {
      const abs = new URL(trimmed, baseUrl);
      if (abs.protocol === 'https:' && isAllowedProxyHost(abs.hostname)) {
        return '/proxy?url=' + encodeURIComponent(abs.href);
      }
    } catch (_) {}
    return line;
  }).join('\n');
}

async function handleProxy(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, { 'Content-Type': 'text/plain' }, 'Method Not Allowed');
  }
  let target;
  try {
    const reqUrl = new URL(req.url, 'http://localhost');
    const raw = reqUrl.searchParams.get('url') || '';
    target = new URL(raw);
  } catch (_) {
    return send(res, 400, { 'Content-Type': 'text/plain' }, 'Invalid url');
  }
  if (target.protocol !== 'https:' || !isAllowedProxyHost(target.hostname)) {
    return send(res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden host');
  }

  const headers = {
    'User-Agent': 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; Quest 3) gzip',
    'Accept': '*/*'
  };
  if (req.headers.range) headers.Range = req.headers.range;

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const upstream = await fetch(target.href, {
      method: req.method,
      headers,
      redirect: 'follow',
      signal: controller.signal
    });
    const finalUrl = new URL(upstream.url);
    if (finalUrl.protocol !== 'https:' || !isAllowedProxyHost(finalUrl.hostname)) {
      return send(res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden redirect host');
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isManifest = /\.m3u8(\?|$)/i.test(finalUrl.pathname + finalUrl.search) ||
      /mpegurl/i.test(contentType);

    if (isManifest && req.method === 'GET' && upstream.ok) {
      const body = rewriteM3u8(await upstream.text(), finalUrl.href);
      return send(res, 200, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-store'
      }, body);
    }

    const outHeaders = {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    };
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (contentLength) outHeaders['Content-Length'] = contentLength;
    if (contentRange) outHeaders['Content-Range'] = contentRange;
    if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;

    res.writeHead(upstream.status, outHeaders);
    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body).on('error', () => {
      if (!res.destroyed) res.destroy();
    }).pipe(res);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (!res.headersSent) {
      send(res, 502, { 'Content-Type': 'text/plain' }, 'Upstream error: ' + error.message);
    } else if (!res.destroyed) {
      res.destroy();
    }
  }
}

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  if (pathname === '/healthz') {
    return send(res, 200, { 'Content-Type': 'text/plain' }, req.method === 'HEAD' ? undefined : 'ok');
  }
  if (!authorized(req)) return send(res, 401, { 'WWW-Authenticate': 'Basic realm="BENUTUBE", charset="UTF-8"' }, 'Unauthorized');
  if (pathname === '/proxy') return handleProxy(req, res);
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
