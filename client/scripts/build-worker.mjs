/**
 * Prepares the Worker half of the deploy after `vite build`.
 *
 * Writes `dist/server/index.js` (the bundled Worker) and `dist/server/wrangler.json`
 * (the root wrangler.jsonc, resolved for that folder). That is the layout the
 * deployment instructions have always used, so a dashboard that runs
 *
 *     npm run build          (or npm run build:cf, which is the same command)
 *     npx wrangler deploy -c dist/server/wrangler.json
 *
 * keeps working. `npm run build` runs this itself, so it does not matter which of the two
 * build commands a dashboard was set up with. Running `npx wrangler deploy` from this
 * folder, without -c, is equivalent: wrangler bundles worker/index.ts itself.
 *
 * The deployment variables are validated here, at build time, so a bad value fails
 * the build with a clear message instead of failing every request in production.
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deployment } from './deployment.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Remove // and block comments and trailing commas, leaving string contents alone. */
export function stripJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 1;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/** The root config, rewritten so every path is relative to dist/server. */
export function serverConfig(base, apiOrigin) {
  const { $schema, main, assets, vars, ...rest } = base;
  void $schema;
  void main;
  return {
    ...rest,
    main: 'index.js',
    assets: { ...assets, directory: '../client', binding: 'ASSETS' },
    vars: { ...vars, API_ORIGIN: apiOrigin },
  };
}

export async function buildWorker(env = process.env) {
  const { internalApi } = deployment(env, true); // throws on a local, insecure or looping origin
  const base = JSON.parse(stripJsonc(readFileSync(join(root, 'wrangler.jsonc'), 'utf8')));
  const out = join(root, 'dist', 'server');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  await build({
    entryPoints: [join(root, 'worker', 'index.ts')],
    outfile: join(out, 'index.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    conditions: ['workerd', 'worker', 'browser'],
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
  });
  writeFileSync(join(out, 'wrangler.json'), `${JSON.stringify(serverConfig(base, internalApi), null, 2)}\n`);
  return { out, apiOrigin: internalApi };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { out, apiOrigin } = await buildWorker();
    console.log(`Worker ready in ${out} (API origin ${apiOrigin})`);
  } catch (error) {
    console.error(`Worker build failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
