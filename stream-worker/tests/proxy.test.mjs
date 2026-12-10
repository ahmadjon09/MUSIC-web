import assert from 'node:assert/strict';
import test from 'node:test';
import { handleStream } from '../src/index.js';

test('audio route forwards Range and signed query, without caching the response', async () => {
  let captured;
  const response = await handleStream(
    new Request('https://dns.vebox.uz/stream/p123?s=session&exp=123&sig=signature', {
      headers: { Range: 'bytes=0-', Cookie: 'must-not-forward' },
    }),
    { STREAMER_ORIGIN: 'https://stream-origin.example' },
    async (request) => {
      captured = request;
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 206,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': '3',
          'Content-Range': 'bytes 0-2/3',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    },
  );

  assert.equal(captured.url, 'https://stream-origin.example/stream/p123?s=session&exp=123&sig=signature');
  assert.equal(captured.headers.get('range'), 'bytes=0-');
  assert.equal(captured.headers.get('cookie'), null);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-2/3');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('cloudflare-cdn-cache-control'), 'no-store');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
});

test('the worker does not handle non-stream URLs or unsupported methods', async () => {
  const env = { STREAMER_ORIGIN: 'https://stream-origin.example' };
  assert.equal((await handleStream(new Request('https://dns.vebox.uz/api/v1/search'), env)).status, 404);
  assert.equal((await handleStream(new Request('https://dns.vebox.uz/stream/id', { method: 'POST' }), env)).status, 405);
  const preflight = await handleStream(new Request('https://dns.vebox.uz/stream/id', { method: 'OPTIONS' }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
});

test('passes through retry-after, chunk headers, and CORS on audio responses', async () => {
  const response = await handleStream(
    new Request('https://dns.vebox.uz/stream/p123?s=s&exp=1&sig=x'),
    { STREAMER_ORIGIN: 'https://stream-origin.example' },
    async () =>
      new Response('busy', {
        status: 503,
        headers: { 'Retry-After': '3', 'X-Auralis-Chunk-Seconds': '15' },
      }),
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '3');
  assert.equal(response.headers.get('x-auralis-chunk-seconds'), '15');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});

test('rejects insecure and malformed origins', async () => {
  const request = new Request('https://dns.vebox.uz/stream/id');
  assert.equal((await handleStream(request, { STREAMER_ORIGIN: 'http://stream-origin.example' })).status, 503);
  assert.equal((await handleStream(request, { STREAMER_ORIGIN: 'not-a-url' })).status, 503);
});
