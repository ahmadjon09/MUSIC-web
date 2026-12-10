import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');

/**
 * What the repo's remaining configuration promises, pinned, so a change that quietly
 * drops one of the checks fails here instead of going unnoticed. (The GitHub Actions
 * workflows were reduced to the two Hugging Face deploys; everything else runs locally.)
 */
describe('node versions', () => {
  it('asks for a Node that every dependency accepts', () => {
    const pkg = JSON.parse(read('client/package.json')) as { engines: { node: string } };
    expect(pkg.engines.node).toBe('>=22.22.2');
    expect(read('client/.nvmrc').trim()).toBe('24');
  });
});

describe('documentation references', () => {
  const root = fileURLToPath(repo);
  const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'dist', 'dev-dist', '.next', 'out', '.wrangler', '__pycache__', '.pytest_cache', '.ruff_cache', '.mypy_cache', 'coverage', '.claude']);
  const TEXT = /\.(md|py|ts|tsx|mjs|json|jsonc|ya?ml|txt|html|css|toml|sh)$|(^|\/)Dockerfile$/;

  function* walk(dir: string): Generator<string> {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(path);
      else if (TEXT.test(entry.name) && statSync(path).size < 1_000_000) yield path;
    }
  }

  it('every docs/<name> file that anything mentions exists', () => {
    const missing: string[] = [];
    let scanned = 0;
    for (const file of walk(root)) {
      scanned += 1;
      for (const match of readFileSync(file, 'utf8').matchAll(/\bdocs\/([A-Za-z0-9_.-]+\.(?:md|patch))\b/g)) {
        if (!existsSync(join(root, 'docs', match[1]!))) missing.push(`${relative(root, file)} mentions docs/${match[1]}`);
      }
    }
    expect(scanned).toBeGreaterThan(150);
    expect(missing).toEqual([]);
  });
});

describe('the KYUM static export & SEO-only Cloudflare Worker', () => {
  it('removed the duplicate Kyum directory and keeps root wrangler.jsonc static-assets-only', () => {
    expect(existsSync(new URL('Kyum', repo))).toBe(false);
    const wrangler = read('wrangler.jsonc');
    expect(wrangler).toContain('"directory": "./client/dist/client"');
    expect(wrangler).toContain('"not_found_handling": "single-page-application"');
    expect(wrangler).not.toContain('"main"');
  });

  it('keeps seo-worker strictly scoped to SEO, OG images, share links, and sitemaps', () => {
    const seoWrangler = read('seo-worker/wrangler.jsonc');
    expect(seoWrangler).toContain('kyum.uz');
    expect(seoWrangler).toContain('auralis.vebox.uz');
    expect(seoWrangler).toContain('/og/*');
    expect(seoWrangler).toContain('/share/*');
    expect(seoWrangler).toContain('/sitemap.xml');
    expect(seoWrangler).not.toContain('/api/*');
    expect(seoWrangler).not.toContain('/stream/*');
  });

  it('lets search and social crawlers in and keeps app-only screens out', () => {
    const robots = read('client/public/robots.txt');
    for (const bot of ['Googlebot', 'Bingbot', 'TelegramBot', 'Twitterbot', 'facebookexternalhit', 'WhatsApp', 'Discordbot']) {
      expect(robots, bot).toContain(bot);
    }
    for (const hidden of ['/admin', '/admin-setup', '/library', '/profile']) {
      expect(robots, hidden).toContain(hidden);
    }
    expect(robots).toContain('https://kyum.uz/sitemap.xml');
  });

  it('gives every static route canonical metadata through makeNextMetadata', () => {
    const root = fileURLToPath(new URL('client/app/', repo));
    const pages: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name === 'page.tsx') pages.push(path);
      }
    };
    walk(root);
    expect(pages.length).toBeGreaterThanOrEqual(15);
    for (const page of pages) {
      const source = readFileSync(page, 'utf8');
      expect(source, `${relative(root, page)} needs metadata or generateMetadata`).toMatch(
        /makeNextMetadata|generateMetadata/,
      );
    }
  });
});
