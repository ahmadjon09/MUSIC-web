/**
 * Finalizes the Next.js 16 static export (`dist/client`) for Zero-Worker Cloudflare Pages:
 * 1. Removes `404.html` and `404/` so Cloudflare Pages' native SPA fallback serves `/index.html`
 *    with HTTP 200 for dynamic client routes (`/track/:id`, `/artist/:id`, `/playlist/:id`)
 *    without a Pages Function or Worker.
 * 2. Scans every emitted `.html` file to collect SHA-256 hashes of inline `<script>` tags
 *    (theme bootstrap + Next.js flight payloads) and writes a strict `_headers` file.
 * 3. Generates `sitemap.xml` (merging live backend `/api/v1/sitemap.xml` when reachable,
 *    or falling back to static + genre routes).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { deployment } from './deployment.mjs';
import { fallbackSitemapXml } from './sitemap.ts';
import { contentSecurityPolicy, headersFile } from './static-headers.ts';

const outDir = join(process.cwd(), 'dist', 'client');
mkdirSync(outDir, { recursive: true });

// Remove 404.html & _not-found so Cloudflare Pages activates zero-worker SPA fallback -> /index.html.
for (const candidate of ['404.html', '404', '_not-found.html', '_not-found']) {
  const target = join(outDir, candidate);
  if (existsSync(target)) {
    rmSync(target, { recursive: true, force: true });
  }
}

function collectHtmlFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectHtmlFiles(full));
    else if (entry.name.endsWith('.html')) results.push(full);
  }
  return results;
}

const pageHashes = new Map();
for (const htmlFile of collectHtmlFiles(outDir)) {
  const hashes = new Set();
  const html = readFileSync(htmlFile, 'utf8');
  const scriptRegex = /<script(?![^>]*\bsrc=)(?![^>]*\btype=['"]application\/ld\+json['"])[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(scriptRegex)) {
    const body = match[1] ?? '';
    if (!body) continue;
    hashes.add(createHash('sha256').update(body, 'utf8').digest('base64'));
  }
  pageHashes.set(relative(outDir, htmlFile).replaceAll('\\', '/'), [...hashes]);
}

const useLocalProxy = process.env.LOCAL_API_PROXY === '1';
const production = !useLocalProxy;
const { site, publicApi } = deployment(process.env, production);
const turnstile = Boolean(process.env.PUBLIC_TURNSTILE_SITE_KEY?.trim());

// Pages limits each _headers line to 2,000 characters. Only authorize the scripts
// in the matching HTML document, not every Flight payload across the export.
const rootHashes = pageHashes.get('index.html');
if (!rootHashes) throw new Error('Static export is missing index.html');
let headers = headersFile(contentSecurityPolicy(rootHashes, publicApi, turnstile));
for (const [file, hashes] of pageHashes) {
  if (file === 'index.html') continue;
  const route = `/${file.replace(/\/index\.html$/, '').replace(/\.html$/, '')}`;
  const policy = contentSecurityPolicy(hashes, publicApi, turnstile);
  for (const path of [route, `${route}/`, `/${file}`]) {
    headers += `\n${path}\n  ! Content-Security-Policy\n  Content-Security-Policy: ${policy}\n`;
  }
}
if (headers.split('\n').some((line) => line.length > 2000)) {
  throw new Error('A generated _headers line exceeds the Cloudflare Pages limit');
}
if (headers.split('\n').filter((line) => line.startsWith('/')).length > 100) {
  throw new Error('Generated _headers exceeds 100 Cloudflare Pages rules');
}
writeFileSync(join(outDir, '_headers'), headers);

async function writeSitemap() {
  let xml = '';
  if (publicApi) {
    try {
      const res = await fetch(`${publicApi.replace(/\/$/, '')}/api/v1/sitemap.xml`, {
        signal: AbortSignal.timeout(6000),
        headers: { Accept: 'application/xml, text/xml' },
      });
      if (res.ok) {
        const body = await res.text();
        if (body.includes('<urlset')) {
          const normalizedSite = site.replace(/\/$/, '');
          xml = body
            .replaceAll('https://auralis.vebox.uz', normalizedSite)
            .replaceAll('https://kyum.uz', normalizedSite)
            .replaceAll('/legal/privacy', '/privacy')
            .replaceAll('/legal/terms', '/terms')
            .replaceAll('/legal/dmca', '/dmca');
        }
      }
    } catch {
      // Offline / CI build: use fallback sitemap.
    }
  }
  if (!xml) xml = fallbackSitemapXml(site);
  writeFileSync(join(outDir, 'sitemap.xml'), xml);
}

await writeSitemap();
console.log(`Static export finalized in ${outDir} (${pageHashes.size} page-specific CSP policies, zero Workers).`);
