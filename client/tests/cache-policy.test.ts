import { describe, expect, it } from 'vitest';
import { cacheControl, cacheKey, cacheRule, storable } from '../src/lib/cache-policy';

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
      '/api/v1/status',
    ]) {
      expect(cacheRule('GET', url(path)), path).toBeNull();
    }
  });

  it('never caches anything but reads', () => {
    expect(cacheRule('POST', url('/api/v1/session'))).toBeNull();
    expect(cacheRule('POST', url('/charts'))).toBeNull();
    expect(cacheRule('HEAD', url('/charts'))).not.toBeNull();
  });

  it('caches catalogue reads and pages', () => {
    expect(cacheRule('GET', url('/api/v1/charts?limit=20'))).toMatchObject({ ttl: 60 });
    expect(cacheRule('GET', url('/api/v1/genres/lofi?limit=24'))?.ttl).toBe(120);
    expect(cacheRule('GET', url('/api/v1/search?q=x&type=tracks'))?.ttl).toBe(60);
    expect(cacheRule('GET', url('/charts'))?.ttl).toBeGreaterThan(0);
    expect(cacheRule('GET', url('/track/123-some-title'))?.ttl).toBeGreaterThan(0);
  });

  it('never caches the status page or its endpoint', () => {
    expect(cacheRule('GET', url('/status'))).toBeNull();
    expect(cacheRule('GET', url('/api/v1/status'))).toBeNull();
  });

  it('leaves static assets to the CDN', () => {
    expect(cacheRule('GET', url('/_astro/index.abc123.js'))).toBeNull();
    expect(cacheRule('GET', url('/favicon.svg'))).toBeNull();
  });

  it('ignores unknown API paths instead of guessing', () => {
    expect(cacheRule('GET', url('/api/v1/unknown'))).toBeNull();
  });
});

describe('cache keys', () => {
  it('normalises parameter order and drops tracking junk', () => {
    const a = cacheKey(url('/search?q=lofi&type=tracks'));
    const b = cacheKey(url('/search?type=tracks&q=lofi&utm_source=x&fbclid=1'));
    expect(a).toBe(b);
  });

  it('keeps parameters that change the response', () => {
    expect(cacheKey(url('/search?q=lofi'))).not.toBe(cacheKey(url('/search?q=house')));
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
});
