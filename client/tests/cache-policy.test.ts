import { describe, expect, it } from 'vitest';
import { lifetimeOf, mayCache, NEVER_CACHE, PUBLIC_READS, underPrefix } from '../src/lib/cache-policy';

const request = (method = 'GET', headers: Record<string, string> = {}) => ({
  method,
  headers: { has: (name: string) => name.toLowerCase() in headers, ...headers },
});

describe('what may be cached', () => {
  it('keeps session-bound and signed endpoints out of the cache', () => {
    for (const path of [
      '/api/v1/session',
      '/api/v1/resolve/123',
      '/api/v1/stream/123',
      '/api/v1/recognize',
      '/api/v1/metrics',
      '/api/v1/diagnostics/catalog',
      '/api/v1/status',
    ]) {
      expect(mayCache(request(), path), path).toBe(false);
    }
  });

  it('keeps accounts, their library and sign-in out of the cache', () => {
    for (const path of [
      '/api/v1/auth/login',
      '/api/v1/auth/register',
      '/api/v1/me',
      '/api/v1/me/events',
      '/api/v1/admin/users',
      '/api/v1/dm/conversations',
      '/api/v1/users/search',
    ]) {
      expect(mayCache(request(), path), path).toBe(false);
    }
  });

  it('never caches a request that carried the account token', () => {
    expect(mayCache(request('GET', { 'x-auth-token': 'abc' }), '/api/v1/charts')).toBe(false);
    expect(mayCache(request('GET'), '/api/v1/charts')).toBe(true);
  });

  it('never caches anything but a read', () => {
    expect(mayCache(request('POST'), '/api/v1/charts')).toBe(false);
    expect(mayCache(request('DELETE'), '/api/v1/charts')).toBe(false);
    expect(mayCache(request('HEAD'), '/api/v1/charts')).toBe(true);
  });

  it('matches whole path segments, not look-alike prefixes', () => {
    expect(mayCache(request(), '/api/v1/media/anything')).toBe(false);
    expect(mayCache(request(), '/api/v1/statuses')).toBe(false);
    expect(mayCache(request(), '/api/v1/charts?limit=5')).toBe(true);
  });

  it('caches the public catalogue reads', () => {
    for (const path of [
      '/api/v1/charts',
      '/api/v1/genres',
      '/api/v1/genres/lofi',
      '/api/v1/search?q=x',
      '/api/v1/tracks/p0123456789abcdef',
      '/api/v1/artists/q01234567890abc',
      '/api/v1/playlists/9001',
      '/api/v1/lyrics/p0123456789abcdef',
      '/api/v1/uptime',
      '/api/v1/art/p0123456789abcdef',
    ]) {
      expect(mayCache(request(), path), path).toBe(true);
    }
  });

  it('keeps the two lists in step with each other', () => {
    // Every path the API marks as public must be a read the browser may keep,
    // and every path the API marks as private must not be.
    for (const prefix of PUBLIC_READS) {
      expect(NEVER_CACHE.includes(prefix), prefix).toBe(false);
    }
    for (const prefix of NEVER_CACHE) {
      expect(PUBLIC_READS.includes(prefix), prefix).toBe(false);
    }
  });
});

describe('path prefixes', () => {
  it('matches the path itself or something below it', () => {
    expect(underPrefix('/api/v1/me', '/api/v1/me')).toBe(true);
    expect(underPrefix('/api/v1/me/state', '/api/v1/me')).toBe(true);
    expect(underPrefix('/api/v1/media/x', '/api/v1/me')).toBe(false);
  });

  it('treats a trailing slash as "strictly inside"', () => {
    expect(underPrefix('/api/v1/genres/lofi', '/api/v1/genres/')).toBe(true);
    expect(underPrefix('/api/v1/genres', '/api/v1/genres/')).toBe(false);
  });
});

describe('the lifetime the API states', () => {
  it('reads it out of the Cache-Control header', () => {
    expect(lifetimeOf('public, max-age=60, s-maxage=60, stale-while-revalidate=300')).toEqual({
      maxAge: 60,
      staleWhileRevalidate: 300,
    });
  });

  it('prefers the shared-cache lifetime when there is one', () => {
    expect(lifetimeOf('public, max-age=30, s-maxage=600')?.maxAge).toBe(600);
  });

  it('refuses a lifetime for a private answer', () => {
    expect(lifetimeOf('private, max-age=60')).toBeNull();
    expect(lifetimeOf('no-store')).toBeNull();
    expect(lifetimeOf('')).toBeNull();
    expect(lifetimeOf(null)).toBeNull();
  });

  it('treats a header without a lifetime as no lifetime', () => {
    expect(lifetimeOf('public')).toBeNull();
    expect(lifetimeOf('no-cache')).toBeNull();
  });
});
