import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('identifies the configured frontend origin on SSR session and catalogue calls', async () => {
  vi.resetModules();
  vi.stubEnv('API_BASE_INTERNAL', 'https://ahmadjon09-fd33d.hf.space');
  vi.stubEnv('PUBLIC_SITE_URL', 'https://auralis-client.maxmudov8883.workers.dev');
  const upstream = vi.fn()
    .mockResolvedValueOnce(Response.json({ token: 'test-session', expires_at: Date.now() / 1000 + 1800 }))
    .mockResolvedValueOnce(Response.json({ items: [], next_cursor: null }));
  vi.stubGlobal('fetch', upstream);
  const { serverApi } = await import('../src/lib/server-api');
  await serverApi.charts();
  expect(upstream).toHaveBeenCalledTimes(2);
  for (const [, options] of upstream.mock.calls) {
    expect(options.headers.Origin).toBe('https://auralis-client.maxmudov8883.workers.dev');
  }
  expect(upstream.mock.calls[1]![1].headers['X-Session-Token']).toBe('test-session');
});
