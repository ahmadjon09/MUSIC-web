/** Public deployment defaults for static builds; no credentials belong here. */
export const SITE_ORIGIN = 'https://auralis.vebox.uz';
export const SPACE_ORIGIN = 'https://ahmadjon09-jdsa8d.hf.space';

function origin(value, name, production) {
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
  if (production && (url.protocol !== 'https:' ||
      ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname))) {
    throw new Error(`${name} must use a public HTTPS origin for production, not a local API address.`);
  }
  return url.origin;
}

/** Resolve at BUILD time: static hosting passes the public backend API origin in production. */
export function deployment(env = {}, production = false) {
  const site = origin(
    env.PUBLIC_SITE_URL?.trim() || (production ? SITE_ORIGIN : 'http://localhost:5173'),
    'PUBLIC_SITE_URL',
    production,
  );
  const publicApi = env.PUBLIC_API_BASE?.trim()
    ? origin(env.PUBLIC_API_BASE.trim(), 'PUBLIC_API_BASE', production)
    : (production ? SPACE_ORIGIN : '');
  const internalApi = origin(
    env.API_BASE_INTERNAL?.trim() || publicApi || (production ? SPACE_ORIGIN : 'http://127.0.0.1:7861'),
    'API_BASE_INTERNAL',
    production,
  );
  if (production && (internalApi === site || publicApi === site)) {
    throw new Error('API origin must point to the backend API domain, not the frontend site.');
  }
  return { site, publicApi, internalApi };
}
