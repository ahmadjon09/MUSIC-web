/**
 * Sitemap, generated per request from the live catalogue.
 *
 * A static file cannot list track and artist pages, because the catalogue moves.
 * This renders the pages that are stable (home, charts, genres, legal) plus a
 * sample of currently-charting tracks, which is what a crawler should start
 * from; track pages are discovered by following links from there.
 */
import type { APIRoute } from 'astro';
import { serverApi } from '../lib/server-api';

export const prerender = false;

export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL('http://localhost:4321')).toString().replace(/\/$/, '');
  const [charts, genres] = await Promise.all([serverApi.charts(50), serverApi.genres()]);

  const urls: { loc: string; changefreq: string; priority: string; lastmod?: string }[] = [
    { loc: `${base}/`, changefreq: 'hourly', priority: '1.0' },
    { loc: `${base}/charts`, changefreq: 'hourly', priority: '0.9' },
    { loc: `${base}/genres`, changefreq: 'weekly', priority: '0.8' },
    { loc: `${base}/search`, changefreq: 'daily', priority: '0.6' },
    { loc: `${base}/recognize`, changefreq: 'monthly', priority: '0.5' },
    { loc: `${base}/about`, changefreq: 'monthly', priority: '0.5' },
    { loc: `${base}/design`, changefreq: 'monthly', priority: '0.3' },
    { loc: `${base}/privacy`, changefreq: 'yearly', priority: '0.2' },
    { loc: `${base}/terms`, changefreq: 'yearly', priority: '0.2' },
    { loc: `${base}/dmca`, changefreq: 'yearly', priority: '0.2' },
  ];

  for (const genre of genres) {
    urls.push({ loc: `${base}/genre/${genre.slug}`, changefreq: 'daily', priority: '0.7' });
  }

  const seen = new Set<string>();
  for (const track of charts.items) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    urls.push({
      loc: `${base}/track/${track.id}`,
      changefreq: 'weekly',
      priority: '0.6',
      ...(track.created_at ? { lastmod: track.created_at.slice(0, 10) } : {}),
    });
  }

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (entry) => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>${entry.lastmod ? `\n    <lastmod>${entry.lastmod}</lastmod>` : ''}
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`,
  )
  .join('\n')}
</urlset>
`;

  return new Response(body, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=1800, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
};

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, (char) =>
    char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '&' ? '&amp;' : char === "'" ? '&apos;' : '&quot;',
  );
}
