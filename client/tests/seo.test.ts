// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seoResponse } from '../worker/seo';
const SITE = 'https://music.example.test';
const API = 'https://api.example.test';
const assets = { fetch: async () => new Response('<html><head><title>Auralis</title><meta name="description" content="Old"><meta property="og:title" content="Old"></head><body></body></html>') };
afterEach(() => vi.unstubAllGlobals());

describe('public share metadata', () => {
  it('renders escaped entity metadata and valid JSON-LD without forwarding credentials', async () => {
    const upstream = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ title: 'Song </script> & "title"', artist: 'Listener', duration_ms: 123000 }));
    vi.stubGlobal('fetch', upstream);
    const response = await seoResponse(new Request(`${SITE}/track/pabc?player=open`, { headers: { 'X-Auth-Token': 'private' } }), { API_ORIGIN: API, ASSETS: assets });
    const html = await response!.text();
    expect(html).toContain(`href="${SITE}/track/pabc"`);
    expect(html).toContain('Song &lt;/script&gt; &amp; &quot;title&quot;');
    expect(html.match(/property="og:title"/g)).toHaveLength(1);
    expect(html).toContain('/api/v1/og.png?kind=track&amp;id=pabc');
    const structured = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]!);
    expect(structured.name).toBe('Song </script> & "title"');
    expect(structured.duration).toBe('PT123S');
    const headers = new Headers(upstream.mock.calls[0]?.[1]?.headers);
    expect(headers.get('X-Auth-Token')).toBeNull();
  });
  it('keeps device playlists out of public metadata', async () => {
    const upstream = vi.fn(); vi.stubGlobal('fetch', upstream);
    expect(await seoResponse(new Request(`${SITE}/playlist/pl_private`), { API_ORIGIN: API, ASSETS: assets })).toBeNull();
    expect(upstream).not.toHaveBeenCalled();
  });
  it('generates a filtered dynamic sitemap and robots rules', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [{ path: '/track/pabc', updated_at: 1700000000 }, { path: '/profile', updated_at: 1 }] })));
    const response = await seoResponse(new Request(`${SITE}/sitemap.xml`), { API_ORIGIN: API });
    const xml = await response!.text();
    expect(xml).toContain(`${SITE}/track/pabc`);
    expect(xml).toContain('<lastmod>2023-11-14T22:13:20.000Z</lastmod>');
    expect(xml).not.toContain('/profile');
    const robots = await seoResponse(new Request(`${SITE}/robots.txt`), {});
    expect(await robots!.text()).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  });
  it('falls back to static routing if public metadata is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await seoResponse(new Request(`${SITE}/track/pabc`), { API_ORIGIN: API, ASSETS: assets })).toBeNull();
  });
});

describe('the shell the edge serves', () => {
  // The asset layer answers /index.html with a 307 redirect and an empty body; the shell
  // only comes from /. A single fake fetch that ignores the path hid the 307 bug — this
  // one honours it.
  const shell = '<html><head><title>Old</title><meta name="description" content="Old"></head><body>app</body></html>';
  const assets307 = {
    fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === '/index.html') return new Response(null, { status: 307, headers: { location: '/', 'content-type': 'text/html; charset=utf-8' } });
      return new Response(shell, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    },
  };

  it('renders the shell for a site page when /index.html 307s to /', async () => {
    const response = await seoResponse(new Request(`${SITE}/`), { API_ORIGIN: API, ASSETS: assets307 });
    expect(response).not.toBeNull();
    expect(response!.status).toBe(200);
    const html = await response!.text();
    expect(html).toContain('<title>Music, everywhere · Auralis</title>');
    expect(html).toContain('rel="canonical"');
    expect(html.length).toBeGreaterThan(200);
  });

  it('falls back to static routing when the shell cannot be read', async () => {
    const failing = { fetch: async () => new Response('not found', { status: 404 }) };
    expect(await seoResponse(new Request(`${SITE}/`), { API_ORIGIN: API, ASSETS: failing })).toBeNull();
  });
});
