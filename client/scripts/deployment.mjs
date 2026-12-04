/** Public deployment defaults for the static build; no credentials belong here. */

/** Where the app is served from. */
export const SITE_ORIGIN = 'https://auralis.vebox.uz';

/** Where the API is served from. */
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

/**
 * Resolve at BUILD time.
 *
 * There is no proxy between the app and the API any more: the browser calls
 * the API where it lives. That address is baked into the JavaScript, so it has
 * to be known when the app is built.
 *
 * `PUBLIC_API_BASE` may be left out, which is what the local preview and the
 * browser suites do: the app then calls its own origin and the preview
 * forwards `/api` to the API. A build that is going to be *deployed* needs the
 * address outright, and `requirePublicApi` is where that is checked.
 *
 * `API_BASE_INTERNAL` is only for the local dev server, which forwards `/api`
 * to the API so the browser can talk to one origin while you work.
 */
export function deployment(env = {}, cloudflare = false) {
  const site = origin(
    env.PUBLIC_SITE_URL?.trim() || (cloudflare ? SITE_ORIGIN : 'http://localhost:5173'),
    'PUBLIC_SITE_URL',
    cloudflare,
  );
  const publicApi = env.PUBLIC_API_BASE?.trim()
    ? origin(env.PUBLIC_API_BASE.trim(), 'PUBLIC_API_BASE', cloudflare)
    : '';
  const internalApi = origin(
    env.API_BASE_INTERNAL?.trim() || publicApi ||
      (cloudflare ? SPACE_ORIGIN : 'http://127.0.0.1:7861'),
    'API_BASE_INTERNAL',
    cloudflare,
  );
  if (cloudflare && (internalApi === site || publicApi === site)) {
    throw new Error('The API origin must point to the API, not to the site itself.');
  }
  return { site, publicApi, internalApi };
}

/**
 * What a deployment needs, checked before anything is published.
 *
 * The browser calls the API directly, so a build that does not say where the
 * API lives would ship an app that cannot reach it. This is checked at the
 * deploy gate rather than at every build, so the local preview and the
 * browser suites — which use the same-origin proxy — can still be built.
 */
export function requirePublicApi(env = {}) {
  const { site, publicApi, internalApi } = deployment(env, true);
  if (!publicApi) {
    throw new Error(
      'PUBLIC_API_BASE must name the API origin (for example https://your-api.host). ' +
      'The app calls the API directly: there is no proxy in front of it any more.',
    );
  }
  return { site, publicApi, internalApi };
}

/**
 * The origins a build is made against.
 *
 * A build that names the API origin is a production build, and is held to the
 * production rules: the API address has to be a public HTTPS origin, and the
 * site defaults to the published one. A build that does not name it is the
 * local preview or the browser suites, where the app calls its own origin and
 * the preview forwards `/api` to the API.
 */
export function buildOrigins(env = {}) {
  return deployment(env, Boolean(env.PUBLIC_API_BASE?.trim()));
}
