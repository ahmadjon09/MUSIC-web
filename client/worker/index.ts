/**
 * The Auralis edge Worker.
 *
 * The web app is a static single-page build that Cloudflare serves straight from
 * its asset layer. Scripts, icons and the service worker bypass this Worker.
 * Public share pages, robots and the sitemap also run here to receive metadata.
 * API requests (see `run_worker_first` in wrangler.jsonc) have three jobs:
 *
 *  1. Forward the call to the API origin. The browser only ever talks to its own
 *     origin, so there is no CORS, no second host to trust and no address to leak.
 *     Range requests and streamed bodies pass through untouched, which is what
 *     keeps seeking in the player working through this hop.
 *  2. Keep the answers that are the same for everybody at the edge (see
 *     cache-policy.ts). Listeners hitting the same chart share one upstream call,
 *     and the API host is not woken for a cover image. The Cache API only stores
 *     anything on a custom domain: on *.workers.dev it silently stores nothing, and
 *     this layer then degrades to a transparent proxy. Browsers (Cache-Control), the
 *     service worker and the API's own caches still apply either way.
 *  3. Decide what the browser may learn about the infrastructure behind us. Only
 *     an allowlist of response headers is forwarded, so internal host names,
 *     replica ids and canonical links added along the way never reach a page.
 *
 * Every failure here is turned into a small JSON envelope with a neutral code;
 * the client maps those to friendly states and never shows them verbatim.
 */

import { seoResponse } from './seo';
import { cacheControl, cacheKey, cacheRule, storable, NO_STORE } from './cache-policy';

export interface Env {
  /** Origin of the API, e.g. https://api.example.com (no path). Set in wrangler.jsonc `vars`. */
  API_ORIGIN?: string;
  /** Static assets binding, present when `assets.binding` is configured. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

/** Request headers worth forwarding. Everything else (cookies, cf-*, hop-by-hop) stays here. */
const FORWARD_REQUEST = new Set([
  'accept',
  'accept-language',
  'content-type',
  'if-modified-since',
  'if-none-match',
  'range',
  'referer',
  'user-agent',
  'x-auth-token',
  'x-session-token',
  'x-device-id',
  'origin',
]);

/** The only response headers a page may see. */
const PASS_RESPONSE = new Set([
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-language',
  'content-length',
  'content-range',
  'content-type',
  'cross-origin-resource-policy',
  'etag',
  'expires',
  'last-modified',
  'retry-after',
  'vary',
  'x-auralis-source',
  'x-content-type-options',
]);

/** How long to wait for the API to start answering (a cold host can take a while). */
const HEADER_TIMEOUT_MS = 28_000;

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': NO_STORE };

function problem(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers: JSON_HEADERS });
}

function edgeCache(): EdgeCache | null {
  const store = (globalThis as { caches?: { default?: EdgeCache } }).caches?.default;
  // A duck-type check keeps a half-implemented global (tests, other runtimes) from throwing mid-request.
  return store && typeof store.match === 'function' && typeof store.put === 'function' ? store : null;
}

function tag(response: Response, state: 'hit' | 'miss' | 'bypass'): Response {
  const headers = new Headers(response.headers);
  headers.set('x-auralis-cache', state);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** A valid, loop-free API origin, or null. */
export function resolveApiOrigin(env: Env, own: URL): URL | null {
  const raw = (env.API_ORIGIN ?? '').trim();
  if (!raw) return null;
  try {
    const target = new URL(raw);
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return null;
    if (target.origin === own.origin) return null; // would proxy to ourselves forever
    return target;
  } catch {
    return null;
  }
}

function upstreamHeaders(request: Request, own: URL): Headers {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (FORWARD_REQUEST.has(name.toLowerCase())) headers.set(name, value);
  }
  // The API gates browser-only routes on where the request came from. A same-origin
  // GET carries no Origin header, so state the origin this Worker is serving.
  if (!headers.has('origin')) headers.set('origin', own.origin);
  // The API rate-limits by visitor; from its side every call comes from this Worker.
  const visitor = request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for');
  if (visitor) headers.set('x-forwarded-for', visitor);
  return headers;
}

function publicHeaders(upstream: Headers): Headers {
  const out = new Headers();
  for (const [name, value] of upstream) {
    if (PASS_RESPONSE.has(name.toLowerCase())) out.set(name, value);
  }
  // The runtime decodes a compressed upstream body for us and re-encodes it for the
  // visitor, so the upstream's encoding and length no longer describe what we send.
  const encoding = upstream.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') out.delete('content-length');
  if (!out.has('x-content-type-options')) out.set('x-content-type-options', 'nosniff');
  // Nothing is cacheable by default: a response only becomes so below, when the
  // cache policy has a rule for it (and then its Cache-Control is rewritten).
  if (!out.has('cache-control')) out.set('cache-control', NO_STORE);
  return out;
}

async function handleApi(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
  const own = new URL(request.url);
  const api = resolveApiOrigin(env, own);
  if (!api) return problem(503, 'api_unavailable', 'The service is not available right now.');

  const method = request.method.toUpperCase();
  const rule = cacheRule(method, own);
  const store = edgeCache();
  // Account calls carry `x-auth-token`; whatever they return may be personal.
  const personal = ['cookie', 'authorization', 'x-auth-token'].some((name) => request.headers.has(name));
  const useCache = Boolean(rule && store && !personal && method === 'GET' && !request.headers.has('range'));
  const key = useCache ? new Request(cacheKey(own), { method: 'GET' }) : null;

  if (useCache && store && key) {
    try {
      const hit = await store.match(key);
      if (hit) return tag(hit, 'hit');
    } catch {
      /* a broken cache lookup must never take the API down */
    }
  }

  const target = `${api.origin}${own.pathname}${own.search}`;
  const body = method === 'GET' || method === 'HEAD' ? undefined : request.body;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers: upstreamHeaders(request, own),
      body,
      redirect: 'manual',
      signal: controller.signal,
      ...(body ? { duplex: 'half' } : {}),
    } as RequestInit);
  } catch {
    return problem(502, 'upstream_unreachable', 'The service is waking up. Try again in a moment.');
  } finally {
    clearTimeout(timer); // the body below may stream for as long as it needs to
  }

  // An upstream redirect would point a browser at an address we never published.
  if (upstream.status >= 300 && upstream.status < 400) {
    return problem(502, 'upstream_redirect', 'The service answered unexpectedly.');
  }

  const response = new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: publicHeaders(upstream.headers),
  });

  if (!rule) return response; // sign-in, streams, tickets: never touched by the cache
  if (!useCache || !store || !key) return tag(response, 'bypass'); // personal, ranged, or no cache here
  // Judge the answer as the API sent it: `response` already carries our no-store default.
  if (!storable(upstream)) return tag(response, 'miss'); // an error or a private answer: served, not kept

  const headers = new Headers(response.headers);
  headers.set('cache-control', cacheControl(rule, upstream.headers.get('cache-control')));
  const stored = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  try {
    // Quota errors and an unavailable cache are not the visitor's problem: swallow them here,
    // where the promise is created, so they never surface as unhandled rejections.
    ctx.waitUntil(store.put(key, stored.clone()).catch(() => undefined));
  } catch {
    /* waitUntil itself unavailable: serve the fresh response anyway */
  }
  return tag(stored, 'miss');
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handleApi(request, env, ctx);
    const seo = await seoResponse(request, env);
    if (seo) return seo;
    // Not an API call. In production assets never reach us; this is the safety net
    // for a routing change, and it still gets the single-page fallback.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};
