// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { resolveApiOrigin, type Env } from '../worker/index';

const SITE = 'https://app.example.test';
const API = 'https://api.example.test';
const env: Env = { API_ORIGIN: API };

class MemoryCache {
  store = new Map<string, Response>();
  matches = 0;
  puts = 0;
  async match(request: Request) {
    this.matches += 1;
    return this.store.get(request.url)?.clone();
  }
  async put(request: Request, response: Response) {
    this.puts += 1;
    this.store.set(request.url, response);
  }
}

const ctx = () => {
  const pending: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void pending.push(p), settle: () => Promise.all(pending) };
};

const call = (path: string, init: RequestInit = {}, e: Env = env) => {
  const c = ctx();
  return worker.fetch(new Request(`${SITE}${path}`, init), e, c).then(async (response) => {
    await c.settle();
    return response;
  });
};

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });

let upstream: ReturnType<typeof vi.fn>;
let cache: MemoryCache;

beforeEach(() => {
  upstream = vi.fn(async () => json({ items: [], next_cursor: null }));
  vi.stubGlobal('fetch', upstream);
  cache = new MemoryCache();
  vi.stubGlobal('caches', { default: cache });
});
afterEach(() => vi.unstubAllGlobals());

const sent = (n = 0) => {
  const [url, init] = upstream.mock.calls[n] as [string, RequestInit & { headers: Headers }];
  return { url, init, headers: init.headers };
};

describe('forwarding to the API', () => {
  it('keeps the path and query, and states the origin it is serving', async () => {
    await call('/api/v1/search?q=lofi&type=tracks', { headers: { 'X-Session-Token': 'sess' } });
    const { url, headers } = sent();
    expect(url).toBe(`${API}/api/v1/search?q=lofi&type=tracks`);
    expect(headers.get('origin')).toBe(SITE);
    expect(headers.get('x-session-token')).toBe('sess');
  });

  it('forwards the account token, and nothing else that identifies the visitor beyond the address', async () => {
    await call('/api/v1/me', {
      headers: {
        'X-Auth-Token': 'acct',
        Cookie: 'a=b',
        Authorization: 'Bearer nope',
        'cf-ray': '123',
        'CF-Connecting-IP': '203.0.113.9',
        'X-Real-IP': '203.0.113.9',
      },
    });
    const { headers } = sent();
    expect(headers.get('x-auth-token')).toBe('acct');
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.9');
    for (const name of ['cookie', 'authorization', 'cf-ray', 'cf-connecting-ip', 'x-real-ip']) {
      expect(headers.has(name), name).toBe(false);
    }
  });

  it("does not override an Origin the browser already set", async () => {
    await call('/api/v1/session', { method: 'POST', body: '{}', headers: { Origin: 'https://other.example.test' } });
    expect(sent().headers.get('origin')).toBe('https://other.example.test');
  });

  it('passes a JSON body through and never caches a sign-in', async () => {
    upstream.mockResolvedValueOnce(json({ token: 't' }));
    const response = await call('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"email":"a@b.co","password":"x"}',
    });
    expect(response.status).toBe(200);
    expect(sent().init.method).toBe('POST');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.has('x-auralis-cache')).toBe(false);
    expect(cache.puts).toBe(0);
  });

  it('passes Range requests and partial responses through untouched', async () => {
    upstream.mockResolvedValueOnce(
      new Response('audio', {
        status: 206,
        headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-4/100', 'accept-ranges': 'bytes', 'content-length': '5' },
      }),
    );
    const response = await call('/api/v1/stream/p0123456789abcdef?sig=x', { headers: { Range: 'bytes=0-4' } });
    expect(sent().headers.get('range')).toBe('bytes=0-4');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-4/100');
    expect(response.headers.get('content-length')).toBe('5');
    expect(await response.text()).toBe('audio');
    expect(cache.puts).toBe(0);
  });
});

describe('what a page may learn about the infrastructure', () => {
  it('forwards an allowlist of response headers and nothing else', async () => {
    upstream.mockResolvedValueOnce(
      json(
        { ok: true },
        {
          headers: {
            link: '<https://host.example.test/spaces/x>; rel="canonical"',
            'x-proxied-host': 'http://10.0.0.7',
            'x-proxied-replica': 'abc-123',
            server: 'internal-gateway',
            via: '1.1 internal',
            'set-cookie': 'sid=1',
            'x-powered-by': 'something',
            'access-control-allow-origin': '*',
            etag: '"v1"',
            vary: 'Origin',
          },
        },
      ),
    );
    const response = await call('/api/v1/healthz');
    const names = [...response.headers.keys()];
    for (const leaked of ['link', 'x-proxied-host', 'x-proxied-replica', 'server', 'via', 'set-cookie', 'x-powered-by', 'access-control-allow-origin']) {
      expect(names, leaked).not.toContain(leaked);
    }
    expect(response.headers.get('etag')).toBe('"v1"');
    expect(response.headers.get('vary')).toBe('Origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(JSON.stringify([...response.headers])).not.toMatch(/10\.0\.0\.7|host\.example|internal/);
  });

  it('drops the encoding and length of a body the runtime already decoded', async () => {
    upstream.mockResolvedValueOnce(json({ a: 1 }, { headers: { 'content-encoding': 'gzip', 'content-length': '17' } }));
    const response = await call('/api/v1/charts');
    expect(response.headers.has('content-encoding')).toBe(false);
    expect(response.headers.has('content-length')).toBe(false);
  });

  it('turns an unreachable upstream into a neutral envelope with no address in it', async () => {
    upstream.mockRejectedValueOnce(new TypeError('fetch failed: connect ECONNREFUSED 10.0.0.7:443'));
    const response = await call('/api/v1/charts');
    const text = await response.text();
    expect(response.status).toBe(502);
    expect(JSON.parse(text).error.code).toBe('upstream_unreachable');
    expect(text).not.toMatch(/10\.0\.0\.7|ECONNREFUSED|api\.example/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('never lets a visitor be redirected to an address that was not published', async () => {
    upstream.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/x' } }));
    const response = await call('/api/v1/art/p0123456789abcdef');
    const text = await response.text();
    expect(response.status).toBe(502);
    expect(response.headers.has('location')).toBe(false);
    expect(text).not.toContain('elsewhere');
  });
});

describe('the edge cache', () => {
  it('stores a catalogue read once and serves the next listener from the edge', async () => {
    const first = await call('/api/v1/charts?limit=20');
    expect(first.headers.get('x-auralis-cache')).toBe('miss');
    expect(first.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=60, stale-while-revalidate=300');
    expect(cache.puts).toBe(1);

    const second = await call('/api/v1/charts?limit=20');
    expect(second.headers.get('x-auralis-cache')).toBe('hit');
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(await second.json()).toEqual({ items: [], next_cursor: null });
  });

  it('treats reordered query parameters and tracking junk as the same entry', async () => {
    await call('/api/v1/search?q=lofi&type=tracks');
    const again = await call('/api/v1/search?type=tracks&utm_source=x&q=lofi');
    expect(again.headers.get('x-auralis-cache')).toBe('hit');
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('never reads or fills the cache for a signed-in request', async () => {
    await call('/api/v1/recommendations?limit=12'); // anonymous: stored
    expect(cache.puts).toBe(1);
    const personal = await call('/api/v1/recommendations?limit=12', { headers: { 'X-Auth-Token': 'acct' } });
    expect(personal.headers.get('x-auralis-cache')).toBe('bypass');
    expect(upstream).toHaveBeenCalledTimes(2); // went to the API, not the shared copy
    expect(cache.puts).toBe(1); // and stored nothing
  });

  it('does not cache sessions, tickets, streams, sign-in or the account', async () => {
    for (const path of ['/api/v1/session', '/api/v1/resolve/p0123456789abcdef', '/api/v1/me', '/api/v1/auth/login', '/api/v1/diagnostics/catalog']) {
      const response = await call(path);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
    expect(cache.puts).toBe(0);
  });

  it('serves but does not keep errors, private answers, or ranged reads', async () => {
    upstream.mockResolvedValueOnce(json({ error: 'x' }, { status: 500 }));
    expect((await call('/api/v1/charts?limit=1')).headers.get('x-auralis-cache')).toBe('miss');
    upstream.mockResolvedValueOnce(json({ items: [] }, { headers: { 'cache-control': 'private, no-store' } }));
    expect((await call('/api/v1/charts?limit=2')).headers.get('x-auralis-cache')).toBe('miss');
    upstream.mockResolvedValueOnce(json({ items: [] }));
    expect((await call('/api/v1/charts?limit=3', { headers: { Range: 'bytes=0-9' } })).headers.get('x-auralis-cache')).toBe('bypass');
    expect(cache.puts).toBe(0);
  });

  it('keeps the API\'s own lifetime for images, and never stretches a short-lived placeholder', async () => {
    upstream.mockResolvedValueOnce(new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=900' } }));
    const placeholder = await call('/api/v1/art/p0123456789abcdef?s=md');
    expect(placeholder.headers.get('cache-control')).toBe('public, max-age=900');

    upstream.mockResolvedValueOnce(new Response('png', { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' } }));
    const real = await call('/api/v1/art/p0123456789abcdef?s=lg');
    expect(real.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  it('keeps working when the platform has no cache', async () => {
    vi.stubGlobal('caches', undefined);
    const response = await call('/api/v1/charts');
    expect(response.status).toBe(200);
    expect(response.headers.get('x-auralis-cache')).toBe('bypass');
  });

  it('survives a cache that throws', async () => {
    vi.stubGlobal('caches', {
      default: {
        match: async () => {
          throw new Error('cache unavailable');
        },
        put: async () => {
          throw new Error('cache unavailable');
        },
      },
    });
    const response = await call('/api/v1/charts');
    expect(response.status).toBe(200);
  });
});

describe('configuration', () => {
  it('answers a neutral 503 when no API origin is configured', async () => {
    const response = await call('/api/v1/charts', {}, {});
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('api_unavailable');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses to proxy to itself', async () => {
    const response = await call('/api/v1/charts', {}, { API_ORIGIN: SITE });
    expect(response.status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(['not a url', 'ftp://files.example.test', '  ', undefined])('rejects an unusable API origin: %s', (value) => {
    expect(resolveApiOrigin({ API_ORIGIN: value }, new URL(SITE))).toBeNull();
  });

  it('accepts an origin with a trailing slash and a path-free result', () => {
    expect(resolveApiOrigin({ API_ORIGIN: `${API}/` }, new URL(SITE))?.origin).toBe(API);
  });

  it('hands anything that is not an API call to the static layer, with its single-page fallback', async () => {
    const assets = { fetch: vi.fn(async () => new Response('<html></html>')) };
    const response = await call('/playlist/pl_abc', {}, { ...env, ASSETS: assets });
    expect(await response.text()).toBe('<html></html>');
    expect(assets.fetch).toHaveBeenCalledTimes(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('answers 404 for a non-API path when there is no static layer bound', async () => {
    expect((await call('/something')).status).toBe(404);
  });
});
