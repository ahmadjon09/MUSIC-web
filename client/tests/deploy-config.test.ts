// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deployment, SITE_ORIGIN, SPACE_ORIGIN } from '../scripts/deployment.mjs';
import { fallbackSitemapXml } from '../scripts/sitemap';
import { contentSecurityPolicy, headersFile, preconnectTag } from '../scripts/static-headers';
import { buildStaticJsonLd, makeNextMetadata, staticOgImage } from '../src/next/seoMeta';

describe('generated headers', () => {
  it('names the inline script by hash and nothing else may run inline', () => {
    const csp = contentSecurityPolicy(['abc123='], '');
    expect(csp).toContain("script-src 'self' 'sha256-abc123='");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('allows imgbb hosts, kyum.uz / auralis.vebox.uz OG hosts and only allows the configured API origin when set', () => {
    const localCsp = contentSecurityPolicy([], '');
    expect(localCsp).toContain("img-src 'self' data: blob: https://i.ibb.co https://ibb.co https://kyum.uz https://auralis.vebox.uz;");
    expect(localCsp).toContain("connect-src 'self'; ");
    expect(localCsp).not.toContain('worker-src');
    expect(contentSecurityPolicy([], SPACE_ORIGIN)).toContain(`connect-src 'self' ${SPACE_ORIGIN}`);
    // The API serves audio too, so media-src names exactly the API origin.
    expect(contentSecurityPolicy([], SPACE_ORIGIN)).toContain(`media-src 'self' blob: ${SPACE_ORIGIN}`);
    expect(contentSecurityPolicy([], SPACE_ORIGIN)).not.toContain('dns.vebox');
    expect(preconnectTag('')).toBe('');
    expect(preconnectTag(SPACE_ORIGIN)).toBe(`<link rel="preconnect" href="${SPACE_ORIGIN}" crossorigin />`);
  });

  it('lets the app use the microphone for song recognition and caches immutable Next.js chunks', () => {
    const file = headersFile(contentSecurityPolicy([], ''));
    expect(file).toContain('microphone=(self)');
    expect(file).toContain('camera=()');
    expect(file).toContain('/_next/static/*\n  Cache-Control: public, max-age=31536000, immutable');
    expect(file).not.toContain('/sw.js');
  });

  it('does not ship Cloudflare Workers/Pages Functions inside client/ or an infinite-loop _redirects rule', () => {
    expect(() => readFileSync(new URL('../public/_redirects', import.meta.url))).toThrow();
    expect(existsSync(new URL('../functions', import.meta.url))).toBe(false);
  });
});

describe('KYUM deployment & Next.js 16 static metadata', () => {
  const scripts = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;

  it('targets https://kyum.uz as primary site and https://ahmadjon09-jdsa8d.hf.space as default API', () => {
    expect(SITE_ORIGIN).toBe('https://kyum.uz');
    expect(SPACE_ORIGIN).toBe('https://ahmadjon09-jdsa8d.hf.space');
    const prod = deployment({}, true);
    expect(prod.publicApi).toBe('https://ahmadjon09-jdsa8d.hf.space');
    expect(prod.site).toBe('https://kyum.uz');
    const legacy = deployment({ PUBLIC_SITE_URL: 'https://auralis.vebox.uz' }, true);
    expect(legacy.site).toBe('https://auralis.vebox.uz');
  });

  it('`npm run build` exports the Next.js 16 static bundle', () => {
    expect(scripts.build).toContain('next build');
    expect(scripts.build).toContain('postbuild-export.mjs');
    expect(scripts['build:cf']).toBe('npm run build');
    expect(scripts['check:cf']).toBeUndefined();
  });

  it('generates valid fallback sitemap XML and caches sitemap/robots', () => {
    const xml = fallbackSitemapXml('https://kyum.uz');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://kyum.uz/</loc>');
    expect(xml).toContain('<loc>https://kyum.uz/genre/uzbek</loc>');
    expect(xml).toContain('<loc>https://kyum.uz/about</loc>');
    expect(xml).toContain('<loc>https://kyum.uz/privacy</loc>');
    expect(xml).not.toContain('/legal/privacy');
    const file = headersFile(contentSecurityPolicy([], ''));
    expect(file).toContain('/sitemap.xml');
    expect(file).toContain('/robots.txt');
  });

  it('builds rich Next.js Metadata, branded OG image URLs and Schema.org JSON-LD graphs', () => {
    const og = staticOgImage('genre', 'uzbek', { title: 'Uzbek Music', artist: 'KYUM' });
    expect(og).toContain('/og/genre/uzbek.png');
    const meta = makeNextMetadata({
      title: 'Uzbek Music',
      description: 'Discover Uzbek songs.',
      path: '/genre/uzbek',
      keywords: ['uzbek music', 'uzbek songs'],
      image: og,
    });
    expect(meta.title).toBe('Uzbek Music · KYUM');
    expect(meta.alternates?.canonical).toBe('https://kyum.uz/genre/uzbek');
    const ld = buildStaticJsonLd({
      title: 'Uzbek Music',
      description: 'Discover Uzbek songs.',
      path: '/genre/uzbek',
    });
    const graph = ld['@graph'] as Array<Record<string, unknown>>;
    expect(graph.some((node) => node['@type'] === 'WebSite')).toBe(true);
    expect(graph.some((node) => node['@type'] === 'WebApplication')).toBe(true);
  });
});
