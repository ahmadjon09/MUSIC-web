import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

const STATIC_ROUTES: Array<[string, string, string]> = [
  ['/', 'daily', '1.0'],
  ['/charts', 'hourly', '0.9'],
  ['/genres', 'weekly', '0.8'],
  ['/search', 'daily', '0.8'],
  ['/recognize', 'weekly', '0.7'],
  ['/about', 'monthly', '0.5'],
  ['/privacy', 'monthly', '0.3'],
  ['/terms', 'monthly', '0.3'],
  ['/dmca', 'monthly', '0.3'],
];

const GENRES = [
  'uzbek', 'pop', 'lofi', 'house', 'techno', 'hiphop', 'electronic',
  'ambient', 'chill', 'jazz', 'synthwave', 'rock', 'rnb', 'drum-and-bass',
];

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function fallbackSitemapXml(siteOrigin: string, now = new Date()): string {
  const base = siteOrigin.replace(/\/$/, '');
  const today = now.toISOString().slice(0, 10);
  const rows: string[] = [];
  for (const [path, freq, prio] of STATIC_ROUTES) {
    rows.push(`  <url><loc>${escapeXml(`${base}${path}`)}</loc><lastmod>${today}</lastmod><changefreq>${freq}</changefreq><priority>${prio}</priority></url>`);
  }
  for (const slug of GENRES) {
    rows.push(`  <url><loc>${escapeXml(`${base}/genre/${slug}`)}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>`);
  }
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...rows, '</urlset>'].join('\n');
}

export function staticSitemap(options: { siteOrigin: string; apiOrigin: string }): Plugin {
  let outDir = 'dist';
  let building = false;
  return {
    name: 'auralis-sitemap',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
      building = config.command === 'build';
    },
    async closeBundle() {
      if (!building) return;
      mkdirSync(outDir, { recursive: true });
      let xml = '';
      if (options.apiOrigin) {
        try {
          const res = await fetch(`${options.apiOrigin.replace(/\/$/, '')}/api/v1/sitemap.xml`, {
            signal: AbortSignal.timeout(8000),
            headers: { Accept: 'application/xml, text/xml' },
          });
          if (res.ok) {
            const body = await res.text();
            if (body.includes('<urlset')) {
              // Older API builds emit `/legal/<page>`; the app answers `/<page>`. A
              // sitemap full of redirects (or 404s) is worse than no entry at all.
              const normalizedOrigin = options.siteOrigin.replace(/\/$/, '');
              xml = body
                .replaceAll('https://auralis.vebox.uz', normalizedOrigin)
                .replaceAll('https://kyum.uz', normalizedOrigin)
                .replaceAll('/legal/privacy', '/privacy')
                .replaceAll('/legal/terms', '/terms')
                .replaceAll('/legal/dmca', '/dmca');
              const about = `${options.siteOrigin.replace(/\/$/, '')}/about`;
              if (!xml.includes(`<loc>${about}</loc>`)) {
                xml = xml.replace('</urlset>', `  <url><loc>${about}</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>\n</urlset>`);
              }
            }
          }
        } catch {
          // Offline or CI sandbox: fall back to static + genre routes.
        }
      }
      if (!xml) xml = fallbackSitemapXml(options.siteOrigin);
      writeFileSync(join(outDir, 'sitemap.xml'), xml);
    },
  };
}
