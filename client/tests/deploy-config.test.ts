// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { handleSeoPage, handleStaticSeoPage } from '../functions/_seo';
import { fallbackSitemapXml } from '../scripts/sitemap';
import { contentSecurityPolicy, headersFile, preconnectTag } from '../scripts/static-headers';

describe('generated headers', () => {
  it('names the inline script by hash and nothing else may run inline', () => {
    const csp = contentSecurityPolicy(['abc123='], '');
    expect(csp).toContain("script-src 'self' 'sha256-abc123='");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('allows imgbb hosts and only allows the API origin when configured', () => {
    const localCsp = contentSecurityPolicy([], '');
    expect(localCsp).toContain("img-src 'self' data: blob: https://i.ibb.co https://ibb.co;");
    expect(localCsp).toContain("connect-src 'self'; ");
    expect(localCsp).not.toContain('worker-src');
    expect(contentSecurityPolicy([], 'https://api.example.test')).toContain("connect-src 'self' https://api.example.test");
    expect(preconnectTag('')).toBe('');
    expect(preconnectTag('https://api.example.test')).toContain('rel="preconnect"');
  });

  it('lets the app use the microphone for song recognition and nothing else sensitive', () => {
    const file = headersFile(contentSecurityPolicy([], ''));
    expect(file).toContain('microphone=(self)');
    expect(file).toContain('camera=()');
    expect(file).toContain('/assets/*\n  Cache-Control: public, max-age=31536000, immutable');
    expect(file).not.toContain('/sw.js');
  });

  it('does not ship a _redirects rule that Cloudflare rejects as an infinite loop', () => {
    expect(() => readFileSync(new URL('../public/_redirects', import.meta.url))).toThrow();
  });

  it('renders a keyword-rich head for a page without a per-item API endpoint', async () => {
    const baseHtml = '<!doctype html><html><head><title>Auralis</title><meta name="description" content="desc" /><meta name="keywords" content="old" /><meta name="robots" content="index,follow" /><meta property="og:title" content="Auralis" /><meta property="og:description" content="desc" /><meta property="og:type" content="website" /><meta property="og:image" content="https://auralis.vebox.uz/og-default.jpg" /><meta name="twitter:image" content="https://auralis.vebox.uz/og-default.jpg" /></head><body></body></html>';
    const assetsFetch = vi.fn(async () => new Response(baseHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const res = await handleStaticSeoPage(
      {
        request: new Request('https://auralis.vebox.uz/genre/uzbek', { headers: { 'user-agent': 'TelegramBot' } }),
        env: { ASSETS: { fetch: assetsFetch } },
        params: {},
        next: async () => new Response('spa'),
      },
      {
        title: 'Uzbek music',
        description: 'Discover Uzbek music.',
        keywords: 'uzbek music, uzbek songs',
        path: '/genre/uzbek',
        image: 'https://auralis.vebox.uz/og/track/p1',
      },
    );
    const html = await res.text();
    expect(html).toContain('<title>Uzbek music · Auralis</title>');
    expect(html).toContain('uzbek music, uzbek songs, Auralis, music streaming, listen online');
    expect(html).toContain('rel="canonical" href="https://auralis.vebox.uz/genre/uzbek"');
    expect(html).toContain('https://auralis.vebox.uz/og/track/p1');
  });
});

describe('the build commands', () => {
  const scripts = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;

  it('`npm run build` builds the static SPA bundle without workers', () => {
    expect(scripts.build).toBe('vite build');
    expect(scripts['build:cf']).toBe('npm run build');
    expect(scripts['check:cf']).toBeUndefined();
  });

  it('generates valid fallback sitemap XML and caches sitemap/robots', () => {
    const xml = fallbackSitemapXml('https://auralis.vebox.uz');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://auralis.vebox.uz/</loc>');
    expect(xml).toContain('<loc>https://auralis.vebox.uz/genre/uzbek</loc>');
    expect(xml).toContain('<loc>https://auralis.vebox.uz/about</loc>');
    expect(xml).toContain('<loc>https://auralis.vebox.uz/privacy</loc>');
    expect(xml).not.toContain('/legal/privacy');
    const file = headersFile(contentSecurityPolicy([], ''));
    expect(file).toContain('/sitemap.xml');
    expect(file).toContain('/robots.txt');
  });

  it('injects dynamic track OG and JSON-LD metadata for crawler previews and skips normal browsers', async () => {
    const baseHtml =
      '<!doctype html><html><head><title>Auralis</title><meta name="description" content="desc" /><meta property="og:title" content="Auralis" /><meta property="og:description" content="desc" /><meta property="og:type" content="website" /><meta property="og:image" content="https://auralis.vebox.uz/og-default.jpg" /><meta name="twitter:image" content="https://auralis.vebox.uz/og-default.jpg" /></head><body></body></html>';
    const nextSpy = vi.fn(async () => new Response('spa', { status: 200 }));
    const assetsFetch = vi.fn(async () => new Response(baseHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }));

    // Normal browser passes through without invoking metadata fetch
    const humanRes = await handleSeoPage(
      {
        request: new Request('https://auralis.vebox.uz/track/p1234', { headers: { 'user-agent': 'Mozilla/5.0' } }),
        env: { ASSETS: { fetch: assetsFetch } },
        params: { id: 'p1234' },
        next: nextSpy,
      },
      'track',
    );
    expect(await humanRes.text()).toBe('spa');
    expect(nextSpy).toHaveBeenCalledOnce();

    // TelegramBot receives full track OG image, title and MusicRecording schema
    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ title: 'Lavanda', artist: 'Gulsanam Mamazoitova', duration_ms: 234000, genre: 'Uzbek Pop' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    try {
      const botRes = await handleSeoPage(
        {
          request: new Request('https://auralis.vebox.uz/track/p1234', { headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } }),
          env: { ASSETS: { fetch: assetsFetch } },
          params: { id: 'p1234' },
          next: nextSpy,
        },
        'track',
      );
      const html = await botRes.text();
      expect(html).toContain('<title>Lavanda — Gulsanam Mamazoitova · Auralis</title>');
      expect(html).toContain('/api/v1/og.png?kind=track&amp;id=p1234&amp;v=3');
      expect(html).toContain('"@type":"MusicRecording"');
    } finally {
      vi.stubGlobal('fetch', origFetch);
    }
  });

  it('renders a keyword-rich head for a page without a per-item API endpoint', async () => {
    const baseHtml = '<!doctype html><html><head><title>Auralis</title><meta name="description" content="desc" /><meta name="keywords" content="old" /><meta name="robots" content="index,follow" /><meta property="og:title" content="Auralis" /><meta property="og:description" content="desc" /><meta property="og:type" content="website" /><meta property="og:image" content="https://auralis.vebox.uz/og-default.jpg" /><meta name="twitter:image" content="https://auralis.vebox.uz/og-default.jpg" /></head><body></body></html>';
    const assetsFetch = vi.fn(async () => new Response(baseHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const res = await handleStaticSeoPage(
      {
        request: new Request('https://auralis.vebox.uz/genre/uzbek', { headers: { 'user-agent': 'TelegramBot' } }),
        env: { ASSETS: { fetch: assetsFetch } },
        params: {},
        next: async () => new Response('spa'),
      },
      {
        title: 'Uzbek music',
        description: 'Discover Uzbek music.',
        keywords: 'uzbek music, uzbek songs',
        path: '/genre/uzbek',
        image: 'https://auralis.vebox.uz/og/track/p1',
      },
    );
    const html = await res.text();
    expect(html).toContain('<title>Uzbek music · Auralis</title>');
    expect(html).toContain('uzbek music, uzbek songs, Auralis, music streaming, listen online');
    expect(html).toContain('rel="canonical" href="https://auralis.vebox.uz/genre/uzbek"');
    expect(html).toContain('https://auralis.vebox.uz/og/track/p1');
  });
});
