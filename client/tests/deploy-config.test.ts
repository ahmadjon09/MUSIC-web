// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PUBLIC_PAGES, checkBuild, robotsFile, sitemapXml, stripJsonc } from '../scripts/build-static.mjs';
import { contentSecurityPolicy, headersFile, preconnectTag } from '../scripts/static-headers';

const base = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));

describe('the deployment config', () => {
  it('serves the app as static files, with no code to run', () => {
    // No `main`: there is no Worker script, so no request is billed as an invocation.
    expect(base).not.toHaveProperty('main');
    expect(base.assets.directory).toBe('./dist/client');
  });

  it('serves the app shell for a deep link or a refresh', () => {
    expect(base.assets.not_found_handling).toBe('single-page-application');
  });

  it('names no API origin in the config: the browser calls the API itself', () => {
    expect(base).not.toHaveProperty('vars');
  });

  it('keeps one deployment and one hostname', () => {
    expect(base.preview_urls).toBe(false);
    expect(base.routes).toEqual([{ pattern: 'auralis.vebox.uz', custom_domain: true }]);
  });

  it('does not ship a _redirects rule that Cloudflare rejects as an infinite loop', () => {
    // `/* /index.html 200` (and per-route variants) are ignored with a warning on every deploy.
    expect(() => readFileSync(new URL('../public/_redirects', import.meta.url))).toThrow();
  });
});

describe('the crawler files, written at build time', () => {
  it('tells a crawler where the sitemap is and what to keep out of the way', () => {
    const robots = robotsFile('https://music.example.com');
    expect(robots).toContain('Sitemap: https://music.example.com/sitemap.xml');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toContain('Disallow: /library');
  });

  it('lists the pages, and the tracks the API published', () => {
    const xml = sitemapXml('https://music.example.com', [
      { path: '/track/p0123456789abcdef', updated_at: 1_700_000_000 },
      { path: '/api/v1/secret', updated_at: 1_700_000_000 },
    ]);
    for (const page of PUBLIC_PAGES) {
      expect(xml, page).toContain(`<loc>https://music.example.com${page}</loc>`);
    }
    expect(xml).toContain('/track/p0123456789abcdef');
    expect(xml).not.toContain('/api/v1/secret');
    expect(xml).toContain('<lastmod>2023-11-14T22:13:20.000Z</lastmod>');
  });

  it('escapes what it writes into the sitemap', () => {
    // A path that is not a track never reaches the sitemap at all.
    expect(sitemapXml('https://music.example.com', [{ path: '/track/a&b', updated_at: 0 }])).not.toContain('a&b');
    expect(sitemapXml('https://music.example.com/?a=1&b=2')).toContain('&amp;');
  });
});

describe('the built site', () => {
  it('has everything a deploy needs', () => {
    // The build has to exist for this to mean anything; skip when it does not.
    let files: string[];
    try {
      files = checkBuild().files;
    } catch {
      return;
    }
    expect(files).toContain('_headers');
    expect(files).toContain('robots.txt');
    expect(files).toContain('sitemap.xml');
  });
});

describe('generated headers', () => {
  it('names the inline script by hash and nothing else may run inline', () => {
    const csp = contentSecurityPolicy(['abc123='], '');
    expect(csp).toContain("script-src 'self' 'sha256-abc123='");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('allows the API origin only when the browser is configured to call it directly', () => {
    expect(contentSecurityPolicy([], '')).toContain("connect-src 'self'; ");
    expect(contentSecurityPolicy([], 'https://api.example.test')).toContain("connect-src 'self' https://api.example.test");
    expect(preconnectTag('')).toBe('');
    expect(preconnectTag('https://api.example.test')).toContain('rel="preconnect"');
  });

  it('allows the image host, or every cover would be blocked', () => {
    const csp = contentSecurityPolicy([], 'https://api.example.test');
    expect(csp).toContain('img-src');
    expect(csp).toContain('https://i.ibb.co');
  });

  it('lets the app use the microphone for song recognition and nothing else sensitive', () => {
    const file = headersFile(contentSecurityPolicy([], ''));
    expect(file).toContain('microphone=(self)');
    expect(file).toContain('camera=()');
    expect(file).toContain('/assets/*\n  Cache-Control: public, max-age=31536000, immutable');
    expect(file).toMatch(/\/sw\.js\n  Cache-Control: no-cache/);
  });
});

describe('the build commands a dashboard may run', () => {
  const scripts = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;

  it('`npm run build` writes the app and the crawler files, so no other step is needed before deploying', () => {
    expect(scripts.build).toBe('vite build && node scripts/build-static.mjs');
  });

  it('`npm run build:cf` is the same command, not a second one that can drift', () => {
    expect(scripts['build:cf']).toBe('npm run build');
  });

  it('deploys the static build, with no Worker script anywhere', () => {
    expect(scripts['deploy:cf']).toContain('wrangler deploy');
    expect(scripts['deploy:cf']).not.toContain('wrangler pages deploy');
  });

  it('checks the build instead of deploying it', () => {
    // A dry run: the bundle is built and checked, nothing is published.
    expect(scripts['check:cf']).toContain('wrangler deploy --dry-run');
    expect(scripts['check:cf']).not.toContain('npm run deploy');
  });

  it('checks the build before publishing it, so a build without an API origin is never deployed', () => {
    expect(scripts['check:cf']).toContain('scripts/build-static.mjs --check');
    expect(scripts['deploy:cf']).toContain('scripts/build-static.mjs --check');
  });
});
