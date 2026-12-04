/// <reference lib="webworker" />
/**
 * The service worker: the app's own cache.
 *
 * There is no Worker in front of the site any more, so this is the only place
 * that keeps an answer around. It does three things:
 *
 *   · **the shell** — the files the app is made of are precached, so the app
 *     opens offline and a deploy is picked up on the next visit;
 *   · **the pictures** — a cover never changes under the same address, so it is
 *     kept and refreshed behind what is on screen;
 *   · **the public catalogue** — a chart, a search or a genre is the same for
 *     everybody, so the last answer is shown at once and refreshed behind it.
 *
 * How long an answer may be kept is not decided here: the API states it in
 * the `Cache-Control` header of every public answer, and the rules in
 * `lib/cache-policy` are read from there. An answer that says it is private,
 * or that belongs to one person, is never stored.
 */
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { StaleWhileRevalidate } from 'workbox-strategies';
import { lifetimeOf } from './lib/cache-policy';

declare const self: ServiceWorkerGlobalScope;

const CACHED_AT = 'x-auralis-cached-at';

/** The files the app is made of. */
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// A deep link or a refresh on any route gets the shell.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/sw\.js$/, /\/[^/?]+\.[^/]+$/],
  }),
);

// Covers: the same bytes for every listener, and they never change.
registerRoute(
  ({ url }) => url.pathname.startsWith('/api/v1/art/'),
  new StaleWhileRevalidate({
    cacheName: 'auralis-art-v1',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 500, maxAgeSeconds: 30 * 24 * 3600 }),
      {
        // Only a public answer is kept, and it is stamped so its age can be
        // measured from when it was stored.
        async cacheWillUpdate({ request, response }) {
          if (!request || request.method !== 'GET') return null;
          if (!response || response.status !== 200) return null;
          if (response.headers.has('set-cookie')) return null;
          const type = (response.headers.get('content-type') || '').toLowerCase();
          if (type.startsWith('audio/') || type.startsWith('video/')) return null;
          if (!lifetimeOf(response.headers.get('cache-control'))) return null;
          const headers = new Headers(response.headers);
          headers.set(CACHED_AT, String(Date.now()));
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        },
        // Fresh for `max-age`, usable while it refreshes for
        // `stale-while-revalidate` after that, and gone after that.
        async cachedResponseWillBeUsed({ cachedResponse }) {
          if (!cachedResponse) return cachedResponse;
          const lifetime = lifetimeOf(cachedResponse.headers.get('cache-control'));
          const at = Number(cachedResponse.headers.get(CACHED_AT) || 0);
          if (!lifetime || !at) return cachedResponse;
          const age = (Date.now() - at) / 1000;
          if (age > lifetime.maxAge + lifetime.staleWhileRevalidate) return undefined;
          return cachedResponse;
        },
      },
    ],
  }),
  'GET',
);

// Public catalogue reads. Never account data, tickets or streams, and never a
// request that carries the account token: those answers belong to one person.
registerRoute(
  ({ url, request }) =>
    request.method === 'GET' &&
    !request.headers.has('x-auth-token') &&
    /^\/api\/v1\/(charts|genres|search|tracks|artists|playlists|uptime)(\/|$)/.test(url.pathname),
  new StaleWhileRevalidate({
    cacheName: 'auralis-catalogue-v1',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 250, maxAgeSeconds: 24 * 3600 }),
      {
        async cacheWillUpdate({ request, response }) {
          if (!request || request.method !== 'GET') return null;
          if (!response || response.status !== 200) return null;
          if (response.headers.has('set-cookie')) return null;
          if (!lifetimeOf(response.headers.get('cache-control'))) return null;
          const headers = new Headers(response.headers);
          headers.set(CACHED_AT, String(Date.now()));
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        },
        async cachedResponseWillBeUsed({ cachedResponse }) {
          if (!cachedResponse) return cachedResponse;
          const lifetime = lifetimeOf(cachedResponse.headers.get('cache-control'));
          const at = Number(cachedResponse.headers.get(CACHED_AT) || 0);
          if (!lifetime || !at) return cachedResponse;
          const age = (Date.now() - at) / 1000;
          if (age > lifetime.maxAge + lifetime.staleWhileRevalidate) return undefined;
          return cachedResponse;
        },
      },
    ],
  }),
  'GET',
);

// The page decides when a new version takes over: a reload under a playing
// song is worse than an old version for a few more minutes.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') void self.skipWaiting();
});
