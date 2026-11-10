/**
 * Same-origin API proxy for local development and previews.
 *
 * In production the browser talks to the Space directly: PUBLIC_API_BASE is the
 * Space's origin, and the API answers CORS plus preflights. But a local preview
 * only exposes one port, and pointing the browser at a second port is exactly how
 * the player ends up calling a listener that is not there. So when this app has
 * an internal upstream and no public base, the client keeps its calls relative
 * (`/api/v1/...`) and this endpoint forwards them server-side.
 *
 * Streaming matters here: Range requests are passed through untouched and the
 * upstream body is piped, so seeking in the player behaves identically whether
 * the audio comes straight from the Space or through this hop. The response is
 * never buffered in memory — a full track must not sit in the render worker.
 */
import type { APIRoute } from 'astro';
import { cacheControl, cacheRule } from '../../lib/cache-policy';

export const prerender = false;

const INTERNAL = (
  import.meta.env.API_BASE_INTERNAL ||
  import.meta.env.PUBLIC_API_BASE ||
  'http://127.0.0.1:7861'
).replace(/\/$/, '');

const ENABLED =
  import.meta.env.ENABLE_API_PROXY === 'true' ||
  (import.meta.env.ENABLE_API_PROXY !== 'false' && !import.meta.env.PUBLIC_API_BASE);

/** Hop-by-hop headers must not be forwarded in either direction. */
const STRIP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'host',
  'content-length',
]);

async function proxy({ request, params, url }: { request: Request; params: Record<string, string | undefined>; url: URL }) {
  if (!ENABLED) {
    return new Response(JSON.stringify({ error: { code: 'proxy_disabled', message: 'API proxy is not enabled.' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }

  const tail = params.path ?? '';
  const target = `${INTERNAL}/api/${tail}${url.search}`;

  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!STRIP.has(name.toLowerCase())) headers.set(name, value);
  }
  // The upstream sees this server's address, not the visitor's; keep the
  // forwarded-for chain so rate limiting and session binding stay meaningful.
  const visitor = request.headers.get('x-forwarded-for');
  if (visitor) headers.set('x-forwarded-for', visitor);

  const method = request.method.toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetch(target, { method, headers, body, redirect: 'manual' });
  } catch {
    return new Response(
      JSON.stringify({ error: { code: 'upstream_unreachable', message: 'The API is not reachable right now.' } }),
      { status: 502, headers: { 'content-type': 'application/json' } },
    );
  }

  const out = new Headers();
  for (const [name, value] of upstream.headers) {
    if (!STRIP.has(name.toLowerCase())) out.set(name, value);
  }
  // Only the endpoints that opt into caching upstream may be cached here.
  // Catalogue reads get a real Cache-Control so the edge layer in
  // src/middleware.ts is allowed to store them; everything session-bound stays
  // `no-store`.
  if (!out.has('cache-control')) {
    const rule = cacheRule(method, new URL(target));
    out.set('cache-control', rule ? cacheControl(rule) : 'no-store');
  }

  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export const GET: APIRoute = (ctx) => proxy(ctx);
export const HEAD: APIRoute = (ctx) => proxy(ctx);
export const POST: APIRoute = (ctx) => proxy(ctx);
export const OPTIONS: APIRoute = (ctx) => proxy(ctx);
