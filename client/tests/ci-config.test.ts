import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');

/**
 * What is left of the GitHub Actions setup, pinned, so a workflow reappears (or one of
 * the two deploys quietly disappears) fails here instead of going unnoticed.
 */
describe('the workflows directory', () => {
  it('holds exactly the two Hugging Face deploys and nothing else', () => {
    const workflows = readdirSync(new URL('.github/workflows/', repo)).sort();
    expect(workflows).toEqual(['deploy-huggingface.yml', 'deploy-streamer.yml']);
  });

  it('the streamer deploy syncs streamer/ with the streamer account token', () => {
    const deploy = read('.github/workflows/deploy-streamer.yml');
    expect(deploy).toContain('streamer/ space/');
    expect(deploy).toContain('${{ secrets.HF_TOKEN_STREAMER }}');
    expect(deploy).not.toContain('${{ secrets.HF_TOKEN }}');
  });
});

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

describe('the Kyum static export (SEO + Cloudflare Pages)', () => {
  it('pins the Pages project to the built output, with no Worker bindings', () => {
    const toml = read('Kyum/wrangler.toml');
    expect(toml).toMatch(/^name = "kyum"$/m);
    expect(toml).toMatch(/^pages_build_output_dir = "out"$/m);
    expect(toml).not.toContain('[['); // zero Workers, zero Functions, zero bindings
  });

  it('bakes every OG card and icon at build time', () => {
    const pkg = JSON.parse(read('Kyum/package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts.prebuild).toBe('node scripts/generate-og.mjs');
    expect(read('Kyum/scripts/generate-og.mjs')).toContain('public/og');
    expect(read('Kyum/.gitignore')).toContain('/public/og/');
    expect(read('Kyum/.gitignore')).toContain('/public/icons/');
    expect(read('Kyum/public/llms.txt')).toContain('# Kyum');
  });

  it('lets the AI crawlers in and keeps app-only screens out', () => {
    const robots = read('Kyum/src/app/robots.ts');
    for (const bot of ['GPTBot', 'PerplexityBot', 'ClaudeBot', 'Google-Extended', 'cohere-ai']) {
      expect(robots, bot).toContain(bot);
    }
    for (const hidden of ['/settings', '/queue', '/login', '/register', '/library']) {
      expect(robots, hidden).toContain(`"${hidden}"`);
    }
    expect(robots).toContain('/sitemap.xml');
  });

  it('gives every static route canonical metadata through staticMeta', () => {
    const root = fileURLToPath(new URL('Kyum/src/app/', repo));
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
      expect(source, `${relative(root, page)} needs staticMeta or generateMetadata`).toMatch(
        /staticMeta|generateMetadata/,
      );
    }
  });
});
