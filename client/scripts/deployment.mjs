/** Public deployment defaults for the Cloudflare build; no credentials belong here. */
export const WORKER_ORIGIN = 'https://auralis-client.maxmudov8883.workers.dev';
export const SPACE_ORIGIN = 'https://ahmadjon09-fd33d.hf.space';

function origin(value, name, cloudflare) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute http(s) origin, including https://.`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} must be an http(s) origin without credentials, path, query or hash.`);
  }
  if (cloudflare && (url.protocol !== 'https:' ||
      ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname))) {
    throw new Error(`${name} must use a public HTTPS origin for Cloudflare, not a local API address.`);
  }
  return url.origin;
}

/** Resolve at BUILD time: runtime Worker variables cannot rewrite browser JS. */
export function deployment(env = {}, cloudflare = false) {
  const site = origin(env.PUBLIC_SITE_URL?.trim() || (cloudflare ? WORKER_ORIGIN : 'http://localhost:5173'), 'PUBLIC_SITE_URL', cloudflare);
  // Empty is intentional: by default browsers keep using the same-origin proxy.
  const publicApi = env.PUBLIC_API_BASE?.trim()
    ? origin(env.PUBLIC_API_BASE.trim(), 'PUBLIC_API_BASE', cloudflare)
    : '';
  const internalApi = origin(env.API_BASE_INTERNAL?.trim() || publicApi ||
    (cloudflare ? SPACE_ORIGIN : 'http://127.0.0.1:7861'), 'API_BASE_INTERNAL', cloudflare);
  if (cloudflare && (internalApi === site || publicApi === site)) {
    throw new Error('API origin must point to the backend Space, not the frontend Worker (proxy loop).');
  }
  return { site, publicApi, internalApi };
}
