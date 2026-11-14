/** Node deployment settings. API origins are server-only. */
function origin(value, name) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(`${name} must be an HTTP origin`);
  return url.origin;
}
export function deployment(env = {}) {
  return {
    site: origin(
      env.PUBLIC_SITE_URL || "http://localhost:4321",
      "PUBLIC_SITE_URL",
    ),
    publicApi: "",
    internalApi: origin(
      env.API_BASE_INTERNAL || "http://127.0.0.1:7861",
      "API_BASE_INTERNAL",
    ),
  };
}
