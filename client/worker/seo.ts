interface SEOEnv { API_ORIGIN?: string; ASSETS?: { fetch(request: Request): Promise<Response> } }
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
const pages = ['/', '/charts', '/genres', '/about', '/terms', '/privacy', '/status'];

async function publicData(env: SEOEnv, own: URL, path: string): Promise<Record<string, unknown> | null> {
  if (!env.API_ORIGIN) return null;
  try {
    const response = await fetch(new URL(path, env.API_ORIGIN), { headers: { Origin: own.origin }, signal: AbortSignal.timeout(2500), redirect: 'error' });
    return response.ok ? await response.json() as Record<string, unknown> : null;
  } catch { return null; }
}

export async function seoResponse(request: Request, env: SEOEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (url.pathname === '/robots.txt') return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /profile\nDisallow: /admin\nDisallow: /library\nDisallow: /*?*modal=\nDisallow: /*?*player=\nSitemap: ${url.origin}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  if (url.pathname === '/sitemap.xml') {
    const data = await publicData(env, url, '/api/v1/seo/sitemap');
    const entries = (data?.items ?? []) as { path: string; updated_at: number }[];
    const paths = [...pages.map((path) => ({ path, updated_at: 0 })), ...entries.filter((entry) => /^\/track\/[A-Za-z0-9_-]+$/.test(entry.path))];
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((entry) => `<url><loc>${escape(url.origin + entry.path)}</loc>${entry.updated_at ? `<lastmod>${new Date(entry.updated_at * 1000).toISOString()}</lastmod>` : ''}</url>`).join('')}</urlset>`, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  }
  const match = /^\/(track|playlist)\/([A-Za-z0-9_-]{1,64})\/?$/.exec(url.pathname);
  const pageNames: Record<string, string> = { '/': 'Music, everywhere', '/charts': 'Charts', '/genres': 'Genres', '/about': 'About', '/terms': 'Terms', '/privacy': 'Privacy', '/status': 'Status' };
  if ((!match && !(url.pathname in pageNames)) || !env.ASSETS) return null;
  const [, kind = 'site', id = ''] = match ?? [];
  // Device/account playlists are not public share pages.
  if (kind === 'playlist' && id!.startsWith('pl_')) return null;
  const data = kind === 'site' ? { title: pageNames[url.pathname], artist: '' } : await publicData(env, url, `/api/v1/seo/${kind}/${id}`);
  if (!data || typeof data.title !== 'string') return null;
  const canonical = url.origin + (url.pathname.replace(/\/$/, '') || '/');
  const title = `${data.title} · Auralis`;
  const description = `${data.title}${data.artist ? ` — ${data.artist}` : ''}. Listen on Auralis.`;
  const image = `${url.origin}/api/v1/og.png?kind=${kind}&id=${id}&v=2`;
  // The asset layer answers /index.html with a 307 to / (an empty body), so the shell
  // has to come from /, which is served directly.
  const asset = await env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET' }));
  if (!asset.ok) return null;
  const structured = kind === 'site' ? { '@context': 'https://schema.org', '@type': 'WebSite', name: 'Auralis', url: url.origin + '/', potentialAction: { '@type': 'SearchAction', target: url.origin + '/search?q={search_term_string}', 'query-input': 'required name=search_term_string' } } : { '@context': 'https://schema.org', '@type': kind === 'track' ? 'MusicRecording' : 'MusicPlaylist', name: data.title, url: canonical, image, byArtist: { '@type': 'MusicGroup', name: data.artist }, ...(data.duration_ms ? { duration: `PT${Math.round(Number(data.duration_ms) / 1000)}S` } : {}) };
  const html = (await asset.text()).replace(/<title>[^<]*<\/title>/, `<title>${escape(title)}</title>`)
    .replace(/<meta\s+(?:name|property)="(?:description|og:[^"]+|twitter:[^"]+)"[^>]*>/g, '')
    .replace('</head>', `<meta name="description" content="${escape(description)}"><link rel="canonical" href="${escape(canonical)}"><meta property="og:type" content="${kind === 'site' ? 'website' : kind === 'track' ? 'music.song' : 'music.playlist'}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${escape(canonical)}"><meta property="og:image" content="${escape(image)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${escape(title)}"><meta name="twitter:description" content="${escape(description)}"><meta name="twitter:image" content="${escape(image)}"><script type="application/ld+json">${json(structured)}</script></head>`);
  const headers = new Headers(asset.headers);
  headers.delete('content-length');
  headers.delete('etag');
  headers.set('cache-control', 'public, max-age=300');
  headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(request.method === 'HEAD' ? null : html, { headers });
}
