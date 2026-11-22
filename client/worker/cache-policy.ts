/**
 * What the Worker may keep at the edge, and for how long.
 *
 * The app is a static single-page build, so the Worker only ever sees `/api/*`.
 * The API lives on a host that is slow to wake and rate-limited once awake; these
 * rules decide in one place which answers a Cloudflare colo may reuse so that ten
 * listeners opening the same chart cost one upstream call.
 *
 * Security boundary: anything that carries a session-bound, account-bound or
 * signed value (session bootstrap, sign-in, the account and its library, stream
 * tickets, resolve, recognize, metrics, diagnostics) is excluded. Those responses
 * differ per listener; a shared cache key would hand one listener another
 * listener's token, history or recommendations.
 */

export interface CacheRule {
  /** Seconds the edge may serve this response without asking upstream again. */
  ttl: number;
  /** Seconds a stale copy may still be served while a refresh runs. */
  swr: number;
  /**
   * Keep the origin's own `Cache-Control` when it states a lifetime. Images use
   * this: a real cover is immutable, a generated placeholder is short-lived so a
   * later successful lookup can replace it. Only the origin knows which it sent.
   */
  upstream?: boolean;
}

/** Query parameters that never change a response; dropping them improves hit rate. */
const IGNORED_PARAMS = new Set(['fbclid', 'gclid']);

/** Endpoints whose body is per-session, per-account, signed, or a one-shot write. */
const UNCACHEABLE_API = [
  '/api/v1/session',
  '/api/v1/auth',
  '/api/v1/admin',
  '/api/v1/me',
  '/api/v1/status',
  '/api/v1/resolve',
  '/api/v1/prefetch',
  '/api/v1/stream',
  '/api/v1/recognize',
  '/api/v1/metrics',
  '/api/v1/diagnostics',
];

/**
 * Does `path` fall under `prefix`? A prefix with a trailing slash means "strictly
 * inside" (`/api/v1/genres/` is one genre, not the list). Without one it means the
 * path itself or anything below it, and nothing that merely starts with the same
 * letters: `/api/v1/me` must not swallow `/api/v1/media`.
 */
function underPrefix(path: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return path.startsWith(prefix);
  return path === prefix || path.startsWith(`${prefix}/`);
}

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
  // The status page's data is public and identical for everyone.
  { prefix: '/api/v1/uptime', rule: { ttl: 30, swr: 120 } },
  // Covers and artist images: the same bytes for every listener, so the edge
  // serves repeat views and the Space is not woken for a picture.
  { prefix: '/api/v1/art', rule: { ttl: 3600, swr: 86_400, upstream: true } },
];

/**
 * Decide whether a request may be served from the edge cache.
 * Returns `null` when the response has to be generated every time.
 */
export function cacheRule(method: string, url: URL): CacheRule | null {
  const verb = method.toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD') return null;

  const path = url.pathname;
  if (path !== '/api' && !path.startsWith('/api/')) return null;
  if (UNCACHEABLE_API.some((prefix) => underPrefix(path, prefix))) return null;
  const match = API_RULES.find((entry) => underPrefix(path, entry.prefix));
  return match ? match.rule : null;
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

/**
 * Cache-Control value for a cacheable response. `own` is what the origin sent: a
 * rule marked `upstream` keeps it when it states a public lifetime.
 */
export function cacheControl(rule: CacheRule, own?: string | null): string {
  if (rule.upstream && own && /(?:^|[\s,])(?:s-maxage|max-age)=\d+/i.test(own) && !/no-store|private/i.test(own)) {
    return own;
  }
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
