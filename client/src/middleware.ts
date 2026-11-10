/**
 * Edge cache for public pages and catalogue reads.
 *
 * Runs in the Cloudflare Worker only. In the Node preview and in `astro dev`
 * there is no Cache API, so this middleware is a pass-through there — no
 * behaviour changes locally, no cache to invalidate by hand.
 *
 * Why it exists: the API lives on a Hugging Face Space that takes seconds to
 * answer cold and rate-limits once warm. Without a cache, ten page views meant
 * ten SSR passes and forty upstream calls. With one, most of those are served
 * from the colo that already asked.
 */
import { defineMiddleware } from 'astro:middleware';
import { cacheControl, cacheKey, cacheRule, storable } from './lib/cache-policy';

type Waitable = { waitUntil?: (promise: Promise<unknown>) => void };

function edgeCache(): Cache | null {
  if (import.meta.env.DEV) return null;
  const candidate = (globalThis as { caches?: { default?: Cache } }).caches;
  const store = candidate?.default;
  // The Cache API is brokered by a binding in some runtimes; a duck-type check
  // keeps a half-implemented global from throwing mid-request.
  return store && typeof store.match === 'function' && typeof store.put === 'function' ? store : null;
}

function waitUntil(locals: unknown, promise: Promise<unknown>): void {
  const runtime = (locals as { runtime?: Waitable } | undefined)?.runtime;
  if (runtime?.waitUntil) {
    try {
      runtime.waitUntil(promise);
      return;
    } catch {
      /* fall through to fire-and-forget */
    }
  }
  void promise.catch(() => undefined);
}

function tag(response: Response, state: 'hit' | 'miss' | 'bypass'): Response {
  const headers = new Headers(response.headers);
  headers.set('x-auralis-cache', state);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const onRequest = defineMiddleware(async (context, next) => {
  const request = context.request;
  const url = new URL(request.url);
  const rule = cacheRule(request.method, url);
  const store = edgeCache();
  const personal = request.headers.has('cookie') || request.headers.has('authorization');

  if (!rule || !store || personal) {
    const response = await next();
    return rule ? tag(response, 'bypass') : response;
  }

  const key = new Request(cacheKey(url), { method: 'GET' });

  try {
    const cached = await store.match(key);
    if (cached) return tag(cached, 'hit');
  } catch {
    /* a broken cache lookup must never take the page down */
  }

  const response = await next();
  if (!storable(response)) return tag(response, 'miss');

  const headers = new Headers(response.headers);
  headers.set('cache-control', cacheControl(rule));
  const cacheable = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });

  try {
    waitUntil(context.locals, store.put(key, cacheable.clone()));
  } catch {
    /* quota or unsupported: serve the fresh response anyway */
  }

  return tag(cacheable, 'miss');
});
