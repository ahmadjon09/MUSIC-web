//! How long an answer may be kept, stated by the API itself.
//!
//! There is no edge proxy in front of this API: the browser calls it
//! directly, and the only caches in the path are the browser's own and the
//! service worker's. A cache can only reuse an answer if the answer says how
//! long it may be kept, so that lifetime is decided here, in one place, and
//! written into `Cache-Control`.
//!
//! Two rules decide it:
//!
//! * **The answer must be the same for everybody.** The session, sign-in, the
//!   account and its library, direct messages and the diagnostics belong to
//!   one person and are never cached. A request that carries an account token
//!   is never cached either, even on a path that is otherwise public — that is
//!   what keeps "sign in and the recommendations change" working.
//! * **The answer must be a plain 200.** An error, a redirect and a partial
//!   answer are served, never kept.
//!
//! The browser and the service worker read the lifetime from this header, so
//! the policy lives here alone. A route that knows better sets its own header,
//! and this leaves it alone.

/// `(path prefix, seconds the browser may keep it, seconds a stale copy may
/// be served while it refreshes)`. The first match wins, so the more specific
/// prefixes come first: one genre is not the list of genres.
const PUBLIC_RULES: &[(&str, u32, u32)] = &[
    ("/api/v1/genres/", 120, 600),
    ("/api/v1/search/suggest", 30, 120),
    ("/api/v1/search", 60, 300),
    ("/api/v1/charts", 60, 300),
    ("/api/v1/genres", 600, 1800),
    ("/api/v1/recommendations", 45, 180),
    ("/api/v1/tracks", 180, 900),
    ("/api/v1/artists", 300, 900),
    ("/api/v1/playlists", 300, 900),
    ("/api/v1/lyrics", 600, 1800),
    ("/api/v1/healthz", 30, 60),
    ("/api/v1/uptime", 30, 120),
    ("/api/v1/art", 3600, 86_400),
];

/// Paths that belong to one person, or that answer once. They are never
/// cached, whatever the request looks like.
const PRIVATE_PREFIXES: &[&str] = &[
    "/api/v1/session",
    "/api/v1/auth",
    "/api/v1/admin",
    "/api/v1/me",
    "/api/v1/dm",
    "/api/v1/users",
    "/api/v1/resolve",
    "/api/v1/prefetch",
    "/api/v1/stream",
    "/api/v1/recognize",
    "/api/v1/metrics",
    "/api/v1/diagnostics",
    "/api/v1/status",
    "/api/v1/seo",
];

/// True when `path` is `prefix` itself or something below it.
///
/// A prefix with a trailing slash means "strictly inside"; without one it
/// means the path itself or anything below it, so `/api/v1/me` never swallows
/// `/api/v1/media`.
pub fn under_prefix(path: &str, prefix: &str) -> bool {
    if prefix.ends_with('/') {
        path.starts_with(prefix)
    } else {
        path == prefix || path.starts_with(&format!("{prefix}/"))
    }
}

/// `(ttl, swr)` for a request, or `None` when its answer may not be cached.
pub fn cache_rule(method: &str, path: &str) -> Option<(u32, u32)> {
    if method != "GET" && method != "HEAD" {
        return None;
    }
    if PRIVATE_PREFIXES.iter().any(|prefix| under_prefix(path, prefix)) {
        return None;
    }
    PUBLIC_RULES
        .iter()
        .find(|(prefix, _, _)| under_prefix(path, prefix))
        .map(|(_, ttl, swr)| (*ttl, *swr))
}

/// The header value a browser, a service worker and a CDN all understand.
pub fn cache_control(ttl: u32, swr: u32) -> String {
    format!("public, max-age={ttl}, s-maxage={ttl}, stale-while-revalidate={swr}")
}
