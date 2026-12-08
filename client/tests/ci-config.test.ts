import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');

/**
 * What CI and the deploy promise, pinned, so a change that quietly drops one of the checks
 * (or adds a browser suite nobody runs) fails here instead of going unnoticed.
 */
describe('the CI workflow', () => {
  const ci = read('.github/workflows/ci.yml');

  it('runs every browser suite in client/e2e, and nothing that does not exist', () => {
    const listed = /suite:\s*\[([^\]]+)\]/.exec(ci)?.[1]?.split(',').map((name) => name.trim()).filter(Boolean) ?? [];
    const present = readdirSync(new URL('client/e2e/', repo))
      .filter((file) => file.endsWith('.test.mjs'))
      .map((file) => file.replace('.test.mjs', ''));
    expect([...listed].sort()).toEqual([...present].sort());
  });

  it('runs the suites through the runner that starts the demo API and the preview', () => {
    expect(ci).toMatch(/node e2e\/run\.mjs \$\{\{ matrix\.suite \}\}/);
    expect(read('client/e2e/run.mjs')).toMatch(/tests\.demo_server/);
  });

  it('scans the repository and the shipped bundle for service names', () => {
    expect(ci).toMatch(/python3 scripts\/check_anonymity\.py --dist client\/dist/);
  });

  it('typechecks, lints i18n, tests and builds the static client bundle', () => {
    const steps = ['npm ci', 'npm run typecheck', 'npm run i18n:check', 'npm test', 'npm run build'];
    for (const step of steps) expect(ci, step).toMatch(new RegExp(`^\\s*(?:- )?run: ${step.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm'));
    expect(ci).not.toContain('check:cf');
  });

  it('takes its Node version from the one file static hosts read, never from a literal', () => {
    const versions = [...ci.matchAll(/node-version(?:-file)?:\s*(\S+)/g)].map((m) => m[1]);
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.every((v) => v === 'client/.nvmrc')).toBe(true);
  });
});

describe('the Cloudflare Pages deploy workflow', () => {
  const deploy = read('.github/workflows/deploy-cloudflare.yml');

  it('does nothing, and says so, until the credentials exist', () => {
    expect(deploy).toMatch(/needs\.credentials\.outputs\.present == 'true'/);
    expect(deploy).toMatch(/::notice/);
  });

  it('runs the same checks as CI before deploying static assets', () => {
    const at = (step: string) => deploy.indexOf(step);
    const steps = ['npm run typecheck', 'npm test', 'npm run build', 'pages deploy dist/client'];
    steps.forEach((step) => expect(at(step), step).toBeGreaterThan(-1));
    expect(steps.map(at)).toEqual([...steps.map(at)].sort((a, b) => a - b));
  });

  it('checks the live site afterwards without expecting a service worker', () => {
    for (const path of ['check "/" 200', 'check "/library" 200']) expect(deploy).toContain(path);
    expect(deploy).not.toContain('/sw.js');
  });

  it('never puts a credential in the file', () => {
    expect(deploy).not.toMatch(/(?:token|secret|key)\s*[:=]\s*['"]?[A-Za-z0-9_-]{24,}/i);
    expect(deploy).toMatch(/\$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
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
    const deploy = read('.github/workflows/deploy-kyum.yml');
    expect(deploy).toContain('wrangler@4 pages deploy out --project-name=kyum');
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
