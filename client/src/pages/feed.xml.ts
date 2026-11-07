/**
 * RSS feed of the current chart. Small, valid, and generated from real data —
 * feed readers get the same snapshot the charts page shows.
 */
import type { APIRoute } from 'astro';
import { serverApi } from '../lib/server-api';

export const prerender = false;

export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL('http://localhost:4321')).toString().replace(/\/$/, '');
  const charts = await serverApi.charts(30);
  const now = new Date().toUTCString();

  const items = charts.items
    .map((track) => {
      const url = `${base}/track/${track.id}`;
      const published = track.created_at ? new Date(track.created_at) : new Date();
      return `    <item>
      <title>${escape(track.title)} — ${escape(track.artist.username)}</title>
      <link>${escape(url)}</link>
      <guid isPermaLink="true">${escape(url)}</guid>
      <pubDate>${published.toUTCString()}</pubDate>
      <description>${escape(
        (track.description || `${track.title} by ${track.artist.username}`).slice(0, 300),
      )}</description>
    </item>`;
    })
    .join('\n');

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Auralis — charts</title>
    <link>${escape(base)}/charts</link>
    <description>The most-played tracks on Auralis right now.</description>
    <language>en</language>
    <lastBuildDate>${now}</lastBuildDate>
    <atom:link href="${escape(base)}/feed.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`;
  return new Response(body, {
    headers: {
      'content-type': 'application/rss+xml; charset=utf-8',
      'cache-control': 'public, max-age=900, s-maxage=1800',
    },
  });
};

function escape(value: string): string {
  return value.replace(/[<>&'"]/g, (char) =>
    char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '&' ? '&amp;' : char === "'" ? '&apos;' : '&quot;',
  );
}
