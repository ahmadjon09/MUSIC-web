/**
 * Prepares the static half of the deploy after `vite build`.
 *
 * There is no Worker. The app is a static single-page build that Cloudflare
 * Pages serves straight from its asset layer, and the browser talks to the API
 * on its own origin. What this script does is the work a Worker used to do at
 * request time, but at build time, where it costs nothing:
 *
 *   · `robots.txt` and `sitemap.xml` are written into the build, so a crawler
 *     gets them without any code running;
 *   · the deployment variables are validated, so a bad value fails the build
 *     with a clear message instead of failing every request in production;
 *   · `dist/server/deploy.json` records what the build was made against, so the
 *     dashboard and the CI logs say the same thing.
 *
 * The build command stays the one the dashboard already runs:
 *
 *     npm run build
 *     npx wrangler pages deploy dist/client --project-name auralis-client
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildOrigins, requirePublicApi } from './deployment.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The pages every visitor may reach. */
export const PUBLIC_PAGES = ['/', '/charts', '/genres', '/about', '/terms', '/privacy', '/status'];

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

const escape = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

/** `robots.txt`: the same rules the Worker used to answer with. */
export function robotsFile(site) {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /profile',
    'Disallow: /admin',
    'Disallow: /library',
    'Disallow: /*?*modal=',
    'Disallow: /*?*player=',
    `Sitemap: ${site}/sitemap.xml`,
    '',
  ].join('\n');
}

/** `sitemap.xml`: the pages, plus the tracks the API knows about. */
export function sitemapXml(site, entries = []) {
  const paths = [
    ...PUBLIC_PAGES.map((path) => ({ path, updated_at: 0 })),
    ...entries.filter((entry) => /^\/track\/[A-Za-z0-9_-]+$/.test(entry.path)),
  ];
  const urls = paths
    .map((entry) => {
      const lastmod = entry.updated_at ? `<lastmod>${new Date(entry.updated_at * 1000).toISOString()}</lastmod>` : '';
      return `<url><loc>${escape(site + entry.path)}</loc>${lastmod}</url>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`;
}

/** The tracks the API has published, or an empty list when it cannot be reached. */
export async function sitemapEntries(apiOrigin) {
  if (!apiOrigin) return [];
  try {
    const response = await fetch(new URL('/api/v1/seo/sitemap', apiOrigin), {
      headers: { Origin: apiOrigin },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

export async function buildStatic(env = process.env) {
  const { site, publicApi } = buildOrigins(env); // the local build may use the same-origin proxy
  const out = join(root, 'dist', 'client');
  if (!existsSync(join(out, 'index.html'))) {
    throw new Error('dist/client is missing: run `vite build` first.');
  }
  const entries = await sitemapEntries(publicApi);
  writeFileSync(join(out, 'robots.txt'), robotsFile(site));
  writeFileSync(join(out, 'sitemap.xml'), sitemapXml(site, entries));

  const server = join(root, 'dist', 'server');
  rmSync(server, { recursive: true, force: true });
  mkdirSync(server, { recursive: true });
  writeFileSync(
    join(server, 'deploy.json'),
    `${JSON.stringify({ site, api: publicApi, pages: PUBLIC_PAGES, tracks: entries.length }, null, 2)}\n`,
  );
  return { out, server, site, publicApi, tracks: entries.length };
}

/** What the built site must have, checked before a deploy. */
export function checkBuild(env = process.env) {
  const out = join(root, 'dist', 'client');
  const required = ['index.html', '_headers', 'robots.txt', 'sitemap.xml', 'sw.js'];
  const missing = required.filter((name) => !existsSync(join(out, name)));
  if (missing.length) {
    throw new Error(`the build is missing ${missing.join(', ')}: run \`npm run build\` first.`);
  }
  const headers = readFileSync(join(out, '_headers'), 'utf8');
  if (!/Content-Security-Policy/.test(headers)) {
    throw new Error('the build has no Content-Security-Policy: run `npm run build` first.');
  }
  // A build that is going to be published has to say where the API lives: the
  // browser calls it directly, so an app built without the address could not
  // reach the API at all.
  const { site, publicApi } = requirePublicApi(env);
  return { out, files: required, site, publicApi };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.includes('--check')) {
      const { files, site, publicApi } = checkBuild();
      console.log(`Build ready (${files.join(', ')}, site ${site}, API ${publicApi})`);
    } else {
      const { site, publicApi, tracks } = await buildStatic();
      console.log(`Static build ready (site ${site}, API ${publicApi}, ${tracks} tracks in the sitemap)`);
    }
  } catch (error) {
    console.error(`Build check failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
