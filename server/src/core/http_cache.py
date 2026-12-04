"""How long an API answer may be kept, stated by the API itself.

There is no edge proxy in front of this API any more: the browser calls it
directly, and the only caches in the path are the browser's own, the service
worker's, and the in-process read-through caches in ``core.cache``. A cache can
only reuse an answer if the answer says how long it may be kept, so that
lifetime is decided here, in one place, and written into ``Cache-Control``.

Two rules decide it:

* **The answer must be the same for everybody.** Session bootstrap, sign-in,
  the account and its library, direct messages, stream tickets, the
  diagnostics and the recommendations of a signed-in listener belong to one
  person and are never cached. A request that carries an account token is
  never cached either, even on a path that is otherwise public — that is what
  keeps "sign in and the recommendations change" working.
* **The answer must be a plain 200.** An error, a redirect and a partial
  answer are served, never kept.

The browser and the service worker read the lifetime from this header, so the
policy lives here alone. A route that knows better (a cover image that is
immutable, a generated placeholder that is not) sets its own header, and this
middleware leaves it alone.
"""

from __future__ import annotations

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: ``(path prefix, seconds the browser may keep it, seconds a stale copy may be
#: served while it refreshes)``. The first match wins, so the more specific
#: prefixes come first: one genre is not the list of genres.
PUBLIC_RULES: tuple[tuple[str, int, int], ...] = (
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
)

#: Paths that belong to one person, or that answer once. They are never cached,
#: whatever the request looks like.
PRIVATE_PREFIXES: tuple[str, ...] = (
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
)


def under_prefix(path: str, prefix: str) -> bool:
    """True when ``path`` is ``prefix`` itself or something below it.

    A prefix with a trailing slash means "strictly inside"; without one it
    means the path itself or anything below it, so ``/api/v1/me`` never
    swallows ``/api/v1/media``.
    """
    if prefix.endswith("/"):
        return path.startswith(prefix)
    return path == prefix or path.startswith(f"{prefix}/")


def cache_rule(method: str, path: str) -> tuple[int, int] | None:
    """``(ttl, swr)`` for a request, or ``None`` when it may not be cached."""
    if method.upper() not in {"GET", "HEAD"}:
        return None
    if any(under_prefix(path, prefix) for prefix in PRIVATE_PREFIXES):
        return None
    for prefix, ttl, swr in PUBLIC_RULES:
        if under_prefix(path, prefix):
            return ttl, swr
    return None


def cache_control(ttl: int, swr: int) -> str:
    """The header value a browser, a service worker and a CDN all understand."""
    return f"public, max-age={ttl}, s-maxage={ttl}, stale-while-revalidate={swr}"


class HttpCacheMiddleware:
    """Write the lifetime of a public answer into its ``Cache-Control``."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "GET")
        path = scope.get("path", "")
        rule = cache_rule(method, path)
        headers = Headers(scope=scope)
        personal = bool(headers.get("x-auth-token"))

        if rule is None and not personal:
            await self.app(scope, receive, send)
            return

        async def send_with_cache(message: Message) -> None:
            if message["type"] == "http.response.start":
                out = MutableHeaders(scope=message)
                if personal:
                    # A request that proved who it is gets an answer nobody else
                    # may keep, whatever the path says.
                    if out.get("cache-control") is None:
                        out["cache-control"] = "private, no-store"
                elif rule is not None and message.get("status") == 200:
                    if out.get("cache-control") is None:
                        out["cache-control"] = cache_control(*rule)
            await send(message)

        await self.app(scope, receive, send_with_cache)
