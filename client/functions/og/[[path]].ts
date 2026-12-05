import type { PagesContext } from '../_seo';

const DEFAULT_API = 'https://ahmadjon09-fd33d.hf.space';
const KINDS = new Set(['track', 'artist', 'playlist', 'site']);

/**
 * A clean, same-origin address for a share card: `/og/track/<id>`, `/og/site`.
 *
 * The picture itself is drawn by the API (cover, title, artist and the Auralis mark).
 * This Function keeps that address stable, caches it at the edge, and falls back to the
 * bundled card when the API cannot draw it in time, so a link preview is never blank.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const url = new URL(context.request.url);
  const raw = context.params.id ?? context.params.path;
  const segments = (Array.isArray(raw) ? raw : String(raw ?? '').split('/'))
    .map((part) => decodeURIComponent(part))
    .filter(Boolean);
  const kind = segments[0] ?? 'site';
  const id = segments[1] ?? '';
  if (!KINDS.has(kind) || (kind !== 'site' && !id)) {
    return new Response('Not found', { status: 404 });
  }

  const apiBase = (context.env.PUBLIC_API_BASE || DEFAULT_API).replace(/\/$/, '');
  try {
    const upstream = await fetch(
      `${apiBase}/api/v1/og.png?kind=${encodeURIComponent(kind)}${id ? `&id=${encodeURIComponent(id)}` : ''}&v=3`,
      { signal: AbortSignal.timeout(4500), headers: { Accept: 'image/png' } },
    );
    if (upstream.ok) {
      return new Response(upstream.body, {
        status: 200,
        headers: {
          'Content-Type': upstream.headers.get('Content-Type') || 'image/png',
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  } catch {
    /* Fall through to the bundled card. */
  }
  const fallback = await context.env.ASSETS.fetch(new Request(new URL('/og-default.jpg', url.origin).toString()));
  return new Response(fallback.body, {
    status: 200,
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
