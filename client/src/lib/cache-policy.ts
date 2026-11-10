/**
 * What may be cached at the edge, and for how long.
 *
 * The site is server-rendered against a Hugging Face Space that is slow to wake
 * (and rate-limited once awake). Every uncached page view used to mean a fresh
 * SSR pass plus several upstream calls, which is why pages took seconds to
 * open. These rules decide in one place what the Worker may keep.
 *
 * Security boundary: anything that carries a session-bound or signed value
 * (session bootstrap, stream tickets, resolve, recognize, metrics, diagnostics)
 * is excluded. Those responses differ per listener; a shared cache key would
 * hand one listener another listener's token.
 */

export interface CacheRule {
  /** Seconds the edge may serve this response without asking upstream again. */
  ttl: number;
  /** Seconds a stale copy may still be served while a refresh runs. */
  swr: number;
}

/** Query parameters that never change a response; dropping them improves hit rate. */
const IGNORED_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'source']);

/** Endpoints whose body is per-session, signed, or a one-shot write. */
const UNCACHEABLE_API = [
  '/api/v1/session',
  // The status page is a health claim; a cached one is a guess.
  '/api/v1/status',
  '/api/v1/resolve/',
  '/api/v1/prefetch/',
  '/api/v1/stream/',
  '/api/v1/recognize',
  '/api/v1/metrics',
  '/api/v1/diagnostics',
];

/** API prefixes. Order matters: the first match wins, most specific first. */
const API_RULES: { prefix: string; rule: CacheRule }[] = [
  { prefix: '/api/v1/genres/', rule: { ttl: 120, swr: 600 } },
  { prefix: '/api/v1/search/suggest', rule: { ttl: 30, swr: 120 } },
  { prefix: '/api/v1/search', rule: { ttl: 60, swr: 300 } },
  { prefix: '/api/v1/charts', rule: { ttl: 60, swr: 300 } },
  { prefix: '/api/v1/genres', rule: { ttl: 600, swr: 1800 } },
  { prefix: '/api/v1/recommendations', rule: { ttl: 45, swr: 180 } },
  { prefix: '/api/v1/tracks', rule: { ttl: 180, swr: 900 } },
  { prefix: '/api/v1/artists', rule: { ttl: 300, swr: 900 } },
  { prefix: '/api/v1/playlists', rule: { ttl: 300, swr: 900 } },
  { prefix: '/api/v1/lyrics', rule: { ttl: 600, swr: 1800 } },
  { prefix: '/api/v1/healthz', rule: { ttl: 30, swr: 60 } },
];

/** Pages that must be rebuilt for every request (live state on the page). */
const LIVE_PAGES = new Set(['/status']);

/** Pages that are cheap to rebuild and never change between requests. */
const STATIC_PAGES = new Set(['/about', '/privacy', '/terms', '/dmca', '/design', '/404']);

const DEFAULT_PAGE_RULE: CacheRule = { ttl: 45, swr: 300 };
const STATIC_PAGE_RULE: CacheRule = { ttl: 900, swr: 3600 };

function isStaticAsset(pathname: string): boolean {
  return (
    pathname.startsWith('/_astro/') ||
    pathname.startsWith('/_image') ||
    /\.(?:css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|txt|xml|webmanifest)$/.test(pathname)
  );
}

/**
 * Decide whether a request may be served from the edge cache.
 * Returns `null` when the response has to be generated every time.
 */
export function cacheRule(method: string, url: URL): CacheRule | null {
  const verb = method.toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD') return null;

  const path = url.pathname;
  if (isStaticAsset(path)) return null;
  if (path === '/api' || path.startsWith('/api/')) {
    if (UNCACHEABLE_API.some((prefix) => path === prefix || path.startsWith(prefix))) return null;
    const match = API_RULES.find((entry) => path.startsWith(entry.prefix));
    return match ? match.rule : null;
  }
  if (LIVE_PAGES.has(path)) return null;
  if (STATIC_PAGES.has(path)) return STATIC_PAGE_RULE;
  return DEFAULT_PAGE_RULE;
}

/**
 * Cache key: origin + path + meaningful query, with tracking junk removed and
 * parameters sorted so `?a=1&b=2` and `?b=2&a=1` are the same entry.
 */
export function cacheKey(url: URL): string {
  const params = new URLSearchParams();
  const entries = [...url.searchParams.entries()]
    .filter(([name]) => !IGNORED_PARAMS.has(name) && !name.startsWith('utm_'))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, value] of entries) params.append(name, value);
  const query = params.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
}

/** Cache-Control value for a cacheable response. */
export function cacheControl(rule: CacheRule): string {
  return `public, max-age=${rule.ttl}, s-maxage=${rule.ttl}, stale-while-revalidate=${rule.swr}`;
}

export const NO_STORE = 'no-store';

/**
 * A response may be stored only when it is a plain 200 that belongs to nobody
 * in particular: no cookies, no private caching, no streamed body.
 */
export function storable(response: Response): boolean {
  if (response.status !== 200) return false;
  if (response.headers.has('set-cookie')) return false;
  const control = (response.headers.get('cache-control') ?? '').toLowerCase();
  if (control.includes('no-store') || control.includes('private')) return false;
  const type = (response.headers.get('content-type') ?? '').toLowerCase();
  if (type.startsWith('audio/') || type.startsWith('video/')) return false;
  return true;
}
