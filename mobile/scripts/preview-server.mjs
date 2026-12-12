// Local QA only: serves the exported web bundle and proxies the API beside it, which is how
// the repository's demo server runs. Not part of the Android app or any deployment.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const root = process.argv[2] ?? 'dist/web';
const port = Number(process.env.PORT ?? 4180);
const api = process.env.API ?? 'http://127.0.0.1:7861';
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  if (url.pathname.startsWith('/api/v1/')) {
    const headers = Object.fromEntries(Object.entries(req.headers)
      .filter(([name]) => !['host', 'connection', 'content-length', 'accept-encoding'].includes(name)));
    const upstream = await fetch(api + url.pathname + url.search, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : req,
      duplex: 'half',
    }).catch(() => null);
    if (!upstream) { res.writeHead(502).end(); return; }
    const passthrough = ['content-length', 'content-range', 'accept-ranges', 'content-disposition', 'etag'];
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
      ...Object.fromEntries(passthrough.flatMap(name => upstream.headers.get(name) ? [[name, upstream.headers.get(name)]] : [])),
    });
    res.end(Buffer.from(await upstream.arrayBuffer()));
    return;
  }
  const path = normalize(join(root, decodeURIComponent(url.pathname)));
  const file = path.startsWith(normalize(root)) && existsSync(path) && statSync(path).isFile() ? path : join(root, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).pipe(res);
}).listen(port, '0.0.0.0');

console.log(`preview on http://0.0.0.0:${port} → ${api}`);
