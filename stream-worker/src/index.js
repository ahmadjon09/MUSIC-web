const RESPONSE_HEADERS = [
  'accept-ranges',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'last-modified',
  'retry-after',
  'x-auralis-chunk-seconds',
  'x-streamer',
];
const REQUEST_HEADERS = ['accept', 'if-range', 'range', 'user-agent'];
const EXPOSE_HEADERS =
  'accept-ranges, content-length, content-range, retry-after, x-auralis-chunk-seconds, x-streamer';

/** A small, non-caching pass-through for audio only. All authorization stays at the origin. */
export async function handleStream(request, env, fetcher = fetch) {
  const incoming = new URL(request.url);
  if (!incoming.pathname.startsWith('/stream/')) {
    return new Response('Not found', { status: 404 });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, If-Range',
        'Access-Control-Max-Age': '86400',
        'Cache-Control': 'no-store',
      },
    });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD, OPTIONS', 'Cache-Control': 'no-store' },
    });
  }

  let origin;
  try {
    origin = new URL(env.STREAMER_ORIGIN);
  } catch {
    return new Response('Stream origin is not configured', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password) {
    return new Response('Invalid stream origin', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  origin.pathname = `${origin.pathname.replace(/\/$/, '')}${incoming.pathname}`;
  origin.search = incoming.search;
  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const upstream = await fetcher(new Request(origin, {
      method: request.method,
      headers,
      redirect: 'manual',
    }));
    const responseHeaders = new Headers();
    for (const name of RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    responseHeaders.set('Access-Control-Allow-Origin', '*');
    responseHeaders.set('Access-Control-Expose-Headers', EXPOSE_HEADERS);
    // Signed links are short-lived and session-bound; do not let either edge cache
    // retain their responses. The audio body itself is streamed without buffering.
    responseHeaders.set('Cache-Control', 'private, no-store');
    responseHeaders.set('CDN-Cache-Control', 'no-store');
    responseHeaders.set('Cloudflare-CDN-Cache-Control', 'no-store');
    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch {
    return new Response('Audio stream is temporarily unavailable', {
      status: 502,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}

export default {
  fetch(request, env) {
    return handleStream(request, env);
  },
};
