import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('API_BASE_INTERNAL', 'https://ahmadjon09-fd33d.hf.space');
  vi.stubEnv('PUBLIC_API_BASE', '');
  vi.stubEnv('ENABLE_API_PROXY', 'true');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function callProxy(method: 'POST' | 'GET', tail: string, init: RequestInit = {}) {
  const route = await import('../src/pages/api/[...path]');
  const url = new URL(`https://auralis-client.maxmudov8883.workers.dev/api/${tail}`);
  // The route only reads these three Astro context fields.
  return route[method]({ request: new Request(url, { ...init, method }), url, params: { path: url.pathname.slice(5) } } as unknown as Parameters<typeof route.POST>[0]);
}

describe('same-origin API forwarding', () => {
  it('forwards session JSON and visitor origin to the configured Space', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('{"token":"test","expires_at":123}', {
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', upstream);
    const response = await callProxy('POST', 'v1/session', {
      headers: { 'Content-Type': 'application/json', Origin: 'https://auralis-client.maxmudov8883.workers.dev' },
      body: '{"turnstile_token":""}',
    });
    expect(response.status).toBe(200);
    expect(upstream.mock.calls[0]![0]).toBe('https://ahmadjon09-fd33d.hf.space/api/v1/session');
    const options = upstream.mock.calls[0]![1];
    expect(options.headers.get('origin')).toBe('https://auralis-client.maxmudov8883.workers.dev');
    expect(new TextDecoder().decode(options.body)).toBe('{"turnstile_token":""}');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('preserves upstream forbidden_origin diagnostics instead of bypassing auth', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":{"code":"forbidden_origin"}}', {
      status: 403, headers: { 'content-type': 'application/json' },
    })));
    const response = await callProxy('POST', 'v1/session', { body: '{}' });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('forbidden_origin');
  });

  it('lets the edge cache catalogue reads but never signed or per-session calls', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"items":[],"next_cursor":null}', {
      headers: { 'content-type': 'application/json' },
    })));
    const charts = await callProxy('GET', 'v1/charts?limit=20');
    expect(charts.headers.get('cache-control')).toContain('s-maxage=60');

    const resolve = await callProxy('GET', 'v1/resolve/123');
    expect(resolve.headers.get('cache-control')).toBe('no-store');
  });

  it('preserves streaming Range requests and partial responses', async () => {
    const upstream = vi.fn().mockResolvedValue(new Response('audio', {
      status: 206, headers: { 'content-range': 'bytes 0-4/100', 'accept-ranges': 'bytes' },
    }));
    vi.stubGlobal('fetch', upstream);
    const response = await callProxy('GET', 'v1/stream/123?sig=example', { headers: { Range: 'bytes=0-4' } });
    expect(upstream.mock.calls[0]![1].headers.get('range')).toBe('bytes=0-4');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-4/100');
  });
});
