import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, MusicAPI } from '../src/core/api';

type Call = { url: string; init: RequestInit };
function server(routes: (path: string) => unknown) {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const body = routes(url.replace('https://api.test/api/v1', ''));
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { calls, fetcher };
}
const session = { token: 'sess', expires_at: Math.floor(Date.now() / 1000) + 900, verified: true, ttl: 900 };
const ticket = {
  track_id: '123', stream_url: '/api/v1/stream/123?sig=abc', download_url: '/api/v1/download/123?sig=def',
  expires_at: 1, duration_ms: 1, format: 'mp3', prefetch_url: null, quality: 'high', quality_ready: true,
};

test('the default fetcher is never detached from its global receiver', async () => {
  const original = globalThis.fetch;
  let receiver: unknown;
  globalThis.fetch = function (this: unknown) { receiver = this; return Promise.resolve(Response.json(session)); } as unknown as typeof fetch;
  try { await new MusicAPI('https://api.test').request('/ping'); } finally { globalThis.fetch = original; }
  assert.equal(receiver, globalThis);
});

test('the API refuses plaintext transports and unsafe paths', async () => {
  assert.throws(() => new MusicAPI('http://api.test'), (e: unknown) => e instanceof ApiError && e.code === 'invalid_origin');
  const { fetcher } = server(() => session);
  const api = new MusicAPI('https://api.test', fetcher);
  await assert.rejects(api.request('/../me'), /invalid_path/);
});

test('a handshake token is attached and re-used for catalogue calls', async () => {
  const { calls, fetcher } = server(() => session);
  const api = new MusicAPI('https://api.test', fetcher);
  await api.request('/ping');
  await api.request('/ping');
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(call => call.url.endsWith('/session')).length, 1, 'session is cached');
  await api.request('/me', { auth: 'account' });
  const me = calls[3];
  const headers = me.init.headers as Record<string, string>;
  assert.equal(headers['X-Auth-Token'], 'account');
  assert.equal(headers['X-Session-Token'], 'sess');
  assert.equal(headers.Origin, 'https://kyum.uz');
  assert.equal(me.init.credentials, 'omit');
});

test('account tokens cannot be spent on catalogue endpoints', async () => {
  const { fetcher } = server(() => session);
  const api = new MusicAPI('https://api.test', fetcher);
  await assert.rejects(api.request('/charts', { auth: 'account' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_scope');
});

test('signed media URLs must stay on this host, this track and this route', async () => {
  const { fetcher } = server(path => path.startsWith('/resolve/') ? ticket : session);
  const api = new MusicAPI('https://api.test', fetcher);
  assert.equal(await api.media('123', 'stream', 'high'), 'https://api.test/api/v1/stream/123?sig=abc');
  assert.equal(await api.media('123', 'download', 'low'), 'https://api.test/api/v1/download/123?sig=def');

  for (const stream_url of ['https://evil.test/api/v1/stream/123?sig=abc', '/api/v1/stream/999?sig=abc', '/api/v1/stream/123', '/api/v1/download/123?sig=abc']) {
    const fake = server(path => path.startsWith('/resolve/') ? { ...ticket, stream_url } : session);
    await assert.rejects(new MusicAPI('https://api.test', fake.fetcher).media('123', 'stream', 'high'), /invalid_ticket/);
  }
});

test('a session_required 401 refreshes once and retries', async () => {
  let handshakes = 0;
  const fetcher = (async (input: RequestInfo | URL) => {
    const path = String(input).replace('https://api.test', '');
    if (path.endsWith('/session')) {
      handshakes += 1;
      return Response.json({ ...session, token: `s${handshakes}` });
    }
    if (handshakes === 1) return new Response(JSON.stringify({ error: { code: 'session_required' } }), { status: 401 });
    return Response.json({ items: [], next_cursor: null });
  }) as typeof fetch;
  const api = new MusicAPI('https://api.test', fetcher);
  const result = await api.request<{ items: unknown[] }>('/charts');
  assert.deepEqual(result.items, []);
  assert.equal(handshakes, 2);
});

test('covers and other media ask for a known render size', () => {
  const { fetcher } = server(() => session);
  const api = new MusicAPI('https://api.test', fetcher);
  assert.equal(api.cover('123', 'md'), 'https://api.test/api/v1/art/123?s=md&fallback=0');
  assert.equal(api.cover('../../x', 'md'), undefined);
});
