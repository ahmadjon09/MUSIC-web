import { describe, expect, it } from 'vitest';
import { cacheControl, cacheKey, cacheRule, storable } from '../worker/cache-policy';

const url = (path: string) => new URL(path, 'https://auralis-client.example.workers.dev');

describe('what may be cached', () => {
  it('keeps session-bound and signed endpoints out of the cache', () => {
    for (const path of [
      '/api/v1/session',
      '/api/v1/resolve/123',
      '/api/v1/stream/123?sig=x',
      '/api/v1/recognize',
      '/api/v1/metrics',
      '/api/v1/diagnostics/catalog',
    ]) {
      expect(cacheRule('GET', url(path)), path).toBeNull();
    }
  });

  it('keeps accounts, their library and sign-in out of the cache', () => {
    for (const path of [
      '/api/v1/auth/login',
      '/api/v1/auth/register',
      '/api/v1/auth/logout',
      '/api/v1/me',
      '/api/v1/admin/dashboard',
      '/api/v1/admin/users',
      '/api/v1/admin/audit',
      '/api/v1/me/events',
      '/api/v1/me/sync',
    ]) {
      expect(cacheRule('GET', url(path)), path).toBeNull();
    }
    expect(cacheRule('PATCH', url('/api/v1/me'))).toBeNull();
  });

  it('matches whole path segments, not look-alike prefixes', () => {
    // `/api/v1/me` must not swallow other routes that merely start with the same letters
    expect(cacheRule('GET', url('/api/v1/media/anything'))).toBeNull(); // unknown, so uncached
    expect(cacheRule('GET', url('/api/v1/metrics'))).toBeNull();
    // and the cacheable list still works under a similar name
    expect(cacheRule('GET', url('/api/v1/charts?limit=5'))).not.toBeNull();
    expect(cacheRule('GET', url('/api/v1/statuses'))).toBeNull(); // unknown
    expect(cacheRule('GET', url('/api/v1/status'))).toBeNull();
    expect(cacheRule('GET', url('/api/v1/status/anything'))).toBeNull();
  });

  it('treats one genre and the list of genres as different things', () => {
    expect(cacheRule('GET', url('/api/v1/genres'))?.ttl).toBe(600);
    expect(cacheRule('GET', url('/api/v1/genres/lofi'))?.ttl).toBe(120);
  });

  it('lets the edge keep the public status data for half a minute', () => {
    expect(cacheRule('GET', url('/api/v1/uptime'))).toMatchObject({ ttl: 30, swr: 120 });
  });

  it('caches images and lets the origin decide how long', () => {
    for (const path of ['/api/v1/art/p0123456789abcdef?s=md', '/api/v1/art/artist/q01234567890abc', '/api/v1/art/u/sig/payload']) {
      expect(cacheRule('GET', url(path)), path).toMatchObject({ upstream: true });
    }
    // avatars carry their own immutable header and are not re-keyed at the edge
    expect(cacheRule('GET', url('/api/v1/avatar/' + 'a'.repeat(64) + '.svg'))).toBeNull();
  });

  it('never caches anything but reads', () => {
    expect(cacheRule('POST', url('/api/v1/session'))).toBeNull();
    expect(cacheRule('POST', url('/api/v1/charts'))).toBeNull();
    expect(cacheRule('HEAD', url('/api/v1/charts'))).not.toBeNull();
  });

  it('caches catalogue reads and pages', () => {
    expect(cacheRule('GET', url('/api/v1/charts?limit=20'))).toMatchObject({ ttl: 60 });
    expect(cacheRule('GET', url('/api/v1/genres/lofi?limit=24'))?.ttl).toBe(120);
    expect(cacheRule('GET', url('/api/v1/search?q=x&type=tracks'))?.ttl).toBe(60);
  });

  it('only ever decides about API paths: pages and assets belong to the static layer', () => {
    for (const path of ['/', '/charts', '/track/p0123456789abcdef', '/assets/index.abc123.js', '/favicon.svg', '/sw.js']) {
      expect(cacheRule('GET', url(path)), path).toBeNull();
    }
  });

  it('ignores unknown API paths instead of guessing', () => {
    expect(cacheRule('GET', url('/api/v1/unknown'))).toBeNull();
  });
});

describe('cache keys', () => {
  it('normalises parameter order and drops tracking junk', () => {
    const a = cacheKey(url('/api/v1/search?q=lofi&type=tracks'));
    const b = cacheKey(url('/api/v1/search?type=tracks&q=lofi&utm_source=x&fbclid=1'));
    expect(a).toBe(b);
  });

  it('keeps parameters that change the response', () => {
    expect(cacheKey(url('/api/v1/search?q=lofi'))).not.toBe(cacheKey(url('/api/v1/search?q=house')));
  });
});

describe('storing a response', () => {
  it('refuses anything that belongs to one listener', () => {
    expect(storable(new Response('x', { status: 200, headers: { 'set-cookie': 'a=b' } }))).toBe(false);
    expect(storable(new Response('x', { status: 200, headers: { 'cache-control': 'private, max-age=60' } }))).toBe(false);
    expect(storable(new Response('x', { status: 200, headers: { 'cache-control': 'no-store' } }))).toBe(false);
    expect(storable(new Response('x', { status: 404 }))).toBe(false);
  });

  it('accepts plain public responses', () => {
    expect(storable(new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))).toBe(true);
    expect(storable(new Response('{}', { headers: { 'content-type': 'application/json' } }))).toBe(true);
  });

  it('writes a Cache-Control the edge understands', () => {
    expect(cacheControl({ ttl: 60, swr: 300 })).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
    );
  });

  it("keeps the origin's own lifetime for images, and ours when it gave none", () => {
    const art = { ttl: 3600, swr: 86_400, upstream: true };
    expect(cacheControl(art, 'public, max-age=31536000, immutable')).toBe('public, max-age=31536000, immutable');
    // a generated placeholder is short-lived on purpose; the edge must not stretch it
    expect(cacheControl(art, 'public, max-age=900')).toBe('public, max-age=900');
    expect(cacheControl(art, null)).toBe('public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
    expect(cacheControl(art, 'no-cache')).toBe('public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
    // an origin that says private or no-store is never turned into a public lifetime
    expect(cacheControl(art, 'private, max-age=60')).toBe('public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
    // a rule that is not marked `upstream` always writes its own
    expect(cacheControl({ ttl: 60, swr: 300 }, 'public, max-age=5')).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
    );
  });
});
