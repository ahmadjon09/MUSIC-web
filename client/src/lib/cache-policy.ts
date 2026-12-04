/**
 * What the browser may keep, and for how long.
 *
 * The API decides: every public answer carries a `Cache-Control` header saying
 * how long it may be kept, and nothing here overrides that. What this module
 * does is decide whether an answer may be stored at all, and read the lifetime
 * out of the header so the service worker can use the API's number instead of a
 * number guessed here.
 *
 * Two answers are never kept, whatever the header says:
 *
 *   · **one that belongs to a person** — the session, the account, its
 *     library, direct messages, a stream ticket. A shared cache key would hand
 *     one listener another listener's history;
 *   · **one that says it is private** — `private` or `no-store` in the
 *     header. The API states this for every signed-in answer.
 */

/** Paths whose answers belong to one person, or that answer once. */
export const NEVER_CACHE: readonly string[] = [
  '/api/v1/session',
  '/api/v1/auth',
  '/api/v1/admin',
  '/api/v1/me',
  '/api/v1/dm',
  '/api/v1/users',
  '/api/v1/resolve',
  '/api/v1/prefetch',
  '/api/v1/stream',
  '/api/v1/recognize',
  '/api/v1/metrics',
  '/api/v1/diagnostics',
  '/api/v1/status',
  '/api/v1/seo',
];

/** The public reads the API marks as cacheable. */
export const PUBLIC_READS: readonly string[] = [
  '/api/v1/charts',
  '/api/v1/genres',
  '/api/v1/search',
  '/api/v1/tracks',
  '/api/v1/artists',
  '/api/v1/playlists',
  '/api/v1/lyrics',
  '/api/v1/uptime',
  '/api/v1/art',
];

/** Is `path` the prefix itself, or something below it? */
export function underPrefix(path: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return path.startsWith(prefix);
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * May this request's answer be stored?
 *
 * Only a read, only a public path, and never a request that proved who it is.
 */
export function mayCache(request: { method: string; headers: { has(name: string): boolean } }, path: string): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (request.headers.has('x-auth-token')) return false;
  // The path decides, not the query: `?limit=5` changes the answer, the route does not.
  const route = path.split('?')[0] ?? path;
  if (NEVER_CACHE.some((prefix) => underPrefix(route, prefix))) return false;
  return PUBLIC_READS.some((prefix) => underPrefix(route, prefix));
}

/** The lifetime the API states, in seconds. */
export interface Lifetime {
  /** How long the answer is fresh. */
  maxAge: number;
  /** How long a stale copy may still be served while it refreshes. */
  staleWhileRevalidate: number;
}

/** Read the lifetime out of a `Cache-Control` header, or `null` when there is none. */
export function lifetimeOf(control: string | null | undefined): Lifetime | null {
  if (!control) return null;
  const text = control.toLowerCase();
  if (text.includes('no-store') || text.includes('private')) return null;
  const maxAge = /s-maxage=(\d+)/.exec(text) ?? /max-age=(\d+)/.exec(text);
  if (!maxAge) return null;
  const swr = /stale-while-revalidate=(\d+)/.exec(text);
  return { maxAge: Number(maxAge[1]), staleWhileRevalidate: swr ? Number(swr[1]) : 0 };
}
