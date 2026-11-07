/** robots.txt — allow the catalogue, keep private surfaces out. */
import type { APIRoute } from 'astro';

export const prerender = false;

export const GET: APIRoute = ({ site }) => {
  const base = (site ?? new URL('http://localhost:4321')).toString().replace(/\/$/, '');
  const body = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /library
Disallow: /search?

Sitemap: ${base}/sitemap.xml
`;
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' },
  });
};
