// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
    const file = headersFile(contentSecurityPolicy([], ''));
    expect(file).toContain('/sitemap.xml');
    expect(file).toContain('/robots.txt');
  });
});
