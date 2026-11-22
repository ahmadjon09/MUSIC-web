// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { serverConfig, stripJsonc } from '../scripts/build-worker.mjs';
import { contentSecurityPolicy, headersFile, preconnectTag } from '../scripts/static-headers';

const base = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));

describe('wrangler.jsonc routing rules', () => {
  it('serves index.html for deep links and refreshes (the single-page fallback)', () => {
    expect(base.assets.not_found_handling).toBe('single-page-application');
  });

  it('runs the Worker for API, public share metadata and crawler files only', () => {
    expect(base.assets.run_worker_first).toEqual(['/api/*', '/track/*', '/playlist/*', '/robots.txt', '/sitemap.xml', '/', '/charts', '/genres', '/about', '/terms', '/privacy', '/status']);
  });

  it('keeps the asset binding so the Worker can fall through safely', () => {
    expect(base.assets.binding).toBe('ASSETS');
  });

  it('does not ship a _redirects rule that Cloudflare rejects as an infinite loop', () => {
    // `/* /index.html 200` (and per-route variants) are ignored with a warning on every deploy.
    expect(() => readFileSync(new URL('../public/_redirects', import.meta.url))).toThrow();
  });

  it('points at the Worker source and a build output folder that exist in the repo layout', () => {
    expect(base.main).toBe('worker/index.ts');
    expect(base.assets.directory).toBe('./dist/client');
  });
});

describe('the dashboard-compatible config (dist/server/wrangler.json)', () => {
  it('re-points every path relative to dist/server and keeps the routing rules', () => {
    const out = serverConfig(base, 'https://api.example.test');
    expect(out.main).toBe('index.js');
    expect(out.assets).toMatchObject({
      directory: '../client',
      binding: 'ASSETS',
      not_found_handling: 'single-page-application',
      run_worker_first: ['/api/*', '/track/*', '/playlist/*', '/robots.txt', '/sitemap.xml', '/', '/charts', '/genres', '/about', '/terms', '/privacy', '/status'],
    });
    expect(out.vars.API_ORIGIN).toBe('https://api.example.test');
    expect(out).not.toHaveProperty('$schema');
  });
});

describe('stripJsonc', () => {
  it('removes comments and trailing commas but leaves strings alone', () => {
    const parsed = JSON.parse(
      stripJsonc(`{
        // a line comment
        "url": "https://example.test/a//b", /* block */
        "list": [1, 2,],
        "text": "not // a comment",
      }`),
    );
    expect(parsed).toEqual({ url: 'https://example.test/a//b', list: [1, 2], text: 'not // a comment' });
  });

  it('copes with escaped quotes inside strings', () => {
    expect(JSON.parse(stripJsonc('{"a": "say \\"hi\\" // still text"}'))).toEqual({ a: 'say "hi" // still text' });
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

  // Cloudflare's dashboard is set up once, by hand, with either `npm run build` or `npm run build:cf`
  // and a deploy command that may point at dist/server/wrangler.json. Both names must leave
  // behind everything that deploy command reads; a build that wrote only dist/client would turn
  // every production build red with a "config not found" at the last step.
  it('`npm run build` writes the app and the Worker half, so no other step is needed before deploying', () => {
    expect(scripts.build).toBe('vite build && node scripts/build-worker.mjs');
  });

  it('`npm run build:cf` is the same command, not a second one that can drift', () => {
    expect(scripts['build:cf']).toBe('npm run build');
  });

  it('the dry-run and the deploy script read the file that build writes', () => {
    expect(scripts['check:cf']).toContain('-c dist/server/wrangler.json');
    expect(scripts['deploy:cf']).toContain('-c dist/server/wrangler.json');
  });
});
