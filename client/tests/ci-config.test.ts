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

  it('builds the client the way Cloudflare does, then checks the built site', () => {
    // Each as a whole line, so `npm run build` is not satisfied by a longer command that starts with it.
    const steps = ['npm ci', 'npm run typecheck', 'npm test', 'npm run build', 'npm run check:cf'];
    for (const step of steps) expect(ci, step).toMatch(new RegExp(`^\\s*(?:- )?run: ${step.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm')); // `- run:` or a `run:` under a named step
    // The dry-run comes straight after a plain `npm run build`: that is what proves one build command is enough.
    expect(ci.indexOf('run: npm run build\n')).toBeLessThan(ci.indexOf('run: npm run check:cf'));
  });

  it('takes its Node version from the one file Cloudflare reads, never from a literal', () => {
    const versions = [...ci.matchAll(/node-version(?:-file)?:\s*(\S+)/g)].map((m) => m[1]);
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.every((v) => v === 'client/.nvmrc')).toBe(true);
  });
});

describe('the Cloudflare deploy workflow', () => {
  const deploy = read('.github/workflows/deploy-cloudflare.yml');

  it('does nothing, and says so, until the credentials exist', () => {
    expect(deploy).toMatch(/needs\.credentials\.outputs\.present == 'true'/);
    expect(deploy).toMatch(/::notice/);
  });

  it('runs the same checks as CI before it ships anything', () => {
    const at = (step: string) => deploy.indexOf(step);
    const steps = ['npm run typecheck', 'npm test', 'npm run build\n', 'npm run check:cf', 'wrangler deploy'];
    steps.forEach((step) => expect(at(step), step).toBeGreaterThan(-1));
    expect(steps.map(at)).toEqual([...steps.map(at)].sort((a, b) => a - b)); // in this order
  });

  it('checks the live site afterwards: the shell, a deep link, the service worker, the manifest', () => {
    for (const path of ['check "/" 200', 'check "/library" 200', 'check "/sw.js" 200', 'check "/manifest.webmanifest" 200']) expect(deploy).toContain(path);
  });

  it('deploys the static build, with no Worker script anywhere', () => {
    expect(deploy).not.toContain('wrangler deploy -c');
    expect(deploy).not.toContain('dist/server/wrangler.json');
    // The API origin is required: the browser calls the API directly.
    expect(deploy).toContain('PUBLIC_API_BASE');
  });

  it('never puts a credential in the file', () => {
    expect(deploy).not.toMatch(/(?:token|secret|key)\s*[:=]\s*['"]?[A-Za-z0-9_-]{24,}/i);
    expect(deploy).toMatch(/\$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  });
});

describe('node versions', () => {
  it('asks for a Node that every dependency accepts', () => {
    const pkg = JSON.parse(read('client/package.json')) as { engines: { node: string } };
    expect(pkg.engines.node).toBe('>=22.22.2'); // react-router and jsdom set this floor
    expect(read('client/.nvmrc').trim()).toBe('24');
  });
});

/**
 * A doc that is deleted or renamed leaves its name behind in comments, example commands and
 * links. Found by hand once (a requirements header and three example commands pointing at
 * files that were gone); this finds it every time.
 */
describe('documentation references', () => {
  const root = fileURLToPath(repo);
  const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'dist', 'dev-dist', '.wrangler', '__pycache__', '.pytest_cache', '.ruff_cache', '.mypy_cache', 'coverage', '.claude']); // .claude: a vendored skill with its own docs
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
    expect(scanned).toBeGreaterThan(150); // it really walked the repository
    expect(missing).toEqual([]);
  });
});
