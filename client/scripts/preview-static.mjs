#!/usr/bin/env node
/**
 * Zero-Worker Cloudflare Pages preview emulator for `dist/client`:
 * - Proxies `/api/*`, `/share/*`, and `/s/*` to `API_BASE_INTERNAL` (default http://127.0.0.1:7861)
 *   including HTTP Range (`206 Partial Content`) audio streaming.
 * - Serves static files and pre-rendered route directories (`/search` -> `/search/index.html`)
 *   without 301 redirect loops when query strings are present.
 * - Falls back to `/index.html` (`200 OK`) for client-side dynamic routes (`/track/:id`, etc.),
 *   matching Cloudflare Pages' zero-worker SPA fallback when `404.html` is absent.
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { deployment } from './deployment.mjs';

const args = process.argv.slice(2);
const argValue = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const host = argValue('--host', '0.0.0.0');
const port = Number(argValue('--port', process.env.PORT || '4173'));
const root = resolve(process.cwd(), 'dist', 'client');
const { internalApi } = deployment(process.env, false);
const targetUrl = new URL(internalApi);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
};

function isFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveStatic(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0') || ['/_headers', '/_redirects'].includes(decoded)) return null;
  const clean = normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  const direct = join(root, clean);
  if (direct !== root && !direct.startsWith(root + sep)) return null;
  if (isFile(direct)) return direct;
  const htmlSibling = `${direct.replace(/\/$/, '')}.html`;
  if (isFile(htmlSibling)) return htmlSibling;
  const dirIndex = join(direct, 'index.html');
  if (isFile(dirIndex)) return dirIndex;
  if (!extname(clean)) {
    const spaShell = join(root, 'index.html');
    if (isFile(spaShell)) return spaShell;
  }
  return null;
}

function proxyRequest(req, res) {
  const transport = targetUrl.protocol === 'https:' ? https : http;
  const proxyReq = transport.request(
    {
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
      path: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        host: targetUrl.host,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    }
    res.end(JSON.stringify({ error: { code: 'upstream_unreachable', message: 'Backend unavailable' } }));
  });
  req.pipe(proxyReq);
}


// Apply the generated Pages rules, including detach-then-replace policies.
function staticHeaders(pathname) {
  const headers = {};
  const file = join(root, '_headers');
  if (!isFile(file)) return headers;
  let matches = false;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (line.startsWith('/')) {
      const pattern = line.trim().split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
      matches = new RegExp(`^${pattern}$`).test(pathname);
    } else if (matches) {
      const value = line.trim();
      if (value.startsWith('! ')) {
        delete headers[value.slice(2).toLowerCase()];
      } else {
        const colon = value.indexOf(':');
        if (colon < 0) continue;
        const name = value.slice(0, colon).toLowerCase();
        const content = value.slice(colon + 1).trim();
        headers[name] = headers[name] ? `${headers[name]}, ${content}` : content;
      }
    }
  }
  // Only the local preview permits Arena's iframe; production keeps both guards.
  delete headers['x-frame-options'];
  if (headers['content-security-policy']) {
    headers['content-security-policy'] = headers['content-security-policy'].replace(/;?\s*frame-ancestors[^;]*/g, '');
  }
  return headers;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/api' ||
    url.pathname.startsWith('/share/') ||
    url.pathname.startsWith('/s/')
  ) {
    proxyRequest(req, res);
    return;
  }

  const file = resolveStatic(url.pathname);
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const cache = url.pathname.startsWith('/_next/static/')
    ? 'public, max-age=31536000, immutable'
    : ext === '.html'
      ? 'no-cache'
      : 'public, max-age=3600';

  res.writeHead(200, {
    'content-type': type,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    ...staticHeaders(url.pathname),
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
});

server.listen(port, host, () => {
  console.log(`Auralis static preview ready on http://${host}:${port}`);
});
