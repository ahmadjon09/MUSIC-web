import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleSeoRequest, isCrawler } from '../src/worker.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmModule = readFileSync(join(root, 'node_modules', '@resvg', 'resvg-wasm', 'index_bg.wasm'));
const fontBuffers = [
  new Uint8Array(readFileSync(join(root, 'assets', 'DejaVuSans.ttf'))),
  new Uint8Array(readFileSync(join(root, 'assets', 'DejaVuSans-Bold.ttf'))),
];

// Minimal valid 1x1 PNG bytes for simulated track cover art.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

test('passes human browser navigation straight through without touching the SPA', async () => {
  let passedThrough = false;
  const res = await handleSeoRequest(
    new Request('https://kyum.uz/track/p123', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/131.0.0.0 Safari/537.36' },
    }),
    { API_ORIGIN: 'https://api.example' },
    null,
    {
      wasmModule,
      fontBuffers,
      fetcher: async () => {
        passedThrough = true;
        return new Response('<html>SPA</html>', { status: 200 });
      },
    },
  );
  assert.equal(passedThrough, true);
  assert.equal(await res.text(), '<html>SPA</html>');
});

test('generates 1200x630 PNG OG images for tracks (with cover art) and for every page', async () => {
  const fetcher = async (url) => {
    const u = String(url);
    if (u.includes('/api/v1/seo/track/p123')) {
      return new Response(
        JSON.stringify({
          title: 'Yor-Yor (Remix 2026)',
          artist: 'Gulsanam Mamazoitova',
          cover_id: 'p123',
          duration_ms: 215000,
          genre: 'Uzbek music',
          playback_count: 14200,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/api/v1/art/track/p123')) {
      return new Response(TINY_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const trackRes = await handleSeoRequest(
    new Request('https://kyum.uz/og/track/p123.png'),
    { API_ORIGIN: 'https://api.example' },
    null,
    { wasmModule, fontBuffers, fetcher },
  );
  assert.equal(trackRes.status, 200);
  assert.equal(trackRes.headers.get('content-type'), 'image/png');
  const trackPng = Buffer.from(await trackRes.arrayBuffer());
  assert.equal(trackPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  // PNG IHDR width/height bytes at offsets 16..24
  assert.equal(trackPng.readUInt32BE(16), 1200);
  assert.equal(trackPng.readUInt32BE(20), 630);

  const chartsRes = await handleSeoRequest(
    new Request('https://auralis.vebox.uz/og/page/charts.png'),
    { API_ORIGIN: 'https://api.example' },
    null,
    { wasmModule, fontBuffers, fetcher },
  );
  assert.equal(chartsRes.status, 200);
  const chartsPng = Buffer.from(await chartsRes.arrayBuffer());
  assert.equal(chartsPng.readUInt32BE(16), 1200);
  assert.equal(chartsPng.readUInt32BE(20), 630);
});

test('serves rich track OG HTML and JSON-LD to crawlers and redirects humans on /share/*', async () => {
  assert.equal(isCrawler('TelegramBot (like TwitterBot)'), true);
  assert.equal(isCrawler('Mozilla/5.0 Chrome/131.0'), false);

  const fetcher = async (url) => {
    if (String(url).includes('/api/v1/seo/track/p123')) {
      return new Response(
        JSON.stringify({ title: 'Lavanda', artist: 'Gulsanam Mamazoitova', genre: 'Pop' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  };

  const botRes = await handleSeoRequest(
    new Request('https://kyum.uz/track/p123', { headers: { 'User-Agent': 'TelegramBot' } }),
    { API_ORIGIN: 'https://api.example' },
    null,
    { wasmModule, fontBuffers, fetcher },
  );
  assert.equal(botRes.status, 200);
  const html = await botRes.text();
  assert.match(html, /Lavanda — Gulsanam Mamazoitova · KYUM/);
  assert.match(html, /property="og:image" content="https:\/\/kyum\.uz\/og\/track\/p123\.png"/);
  assert.match(html, /"@type":"MusicRecording"/);
  assert.match(html, /o&#39;zbek qo&#39;shiqlar|o'zbek qo'shiqlar/);

  const humanShare = await handleSeoRequest(
    new Request('https://kyum.uz/share/track/p123', { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/131.0' } }),
    { API_ORIGIN: 'https://api.example' },
    null,
    { wasmModule, fontBuffers, fetcher },
  );
  assert.equal(humanShare.status, 302);
  assert.equal(humanShare.headers.get('location'), 'https://kyum.uz/track/p123');
});

test('proxies auto-growing sitemap.xml for kyum.uz and auralis.vebox.uz with fallback', async () => {
  const liveSitemap = await handleSeoRequest(
    new Request('https://kyum.uz/sitemap.xml'),
    { API_ORIGIN: 'https://api.example' },
    null,
    {
      wasmModule,
      fontBuffers,
      fetcher: async (url) => {
        assert.match(String(url), /\/api\/v1\/sitemap\.xml\?site=https%3A%2F%2Fkyum\.uz/);
        return new Response(
          '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://kyum.uz/track/p999</loc></url></urlset>',
          { status: 200 },
        );
      },
    },
  );
  assert.equal(liveSitemap.status, 200);
  assert.match(await liveSitemap.text(), /https:\/\/kyum\.uz\/track\/p999/);

  const fallbackSitemap = await handleSeoRequest(
    new Request('https://auralis.vebox.uz/sitemap.xml'),
    { API_ORIGIN: 'https://api.example' },
    null,
    {
      wasmModule,
      fontBuffers,
      fetcher: async () => {
        throw new Error('origin sleeping');
      },
    },
  );
  assert.equal(fallbackSitemap.status, 200);
  assert.match(await fallbackSitemap.text(), /https:\/\/auralis\.vebox\.uz\/genre\/uzbek/);

  const robots = await handleSeoRequest(new Request('https://kyum.uz/robots.txt'), {}, null, { wasmModule, fontBuffers });
  assert.match(await robots.text(), /Sitemap: https:\/\/kyum\.uz\/sitemap\.xml/);
});
