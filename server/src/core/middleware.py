"""Request context: timing, Server-Timing, request ids and structured access logs (pure ASGI)."""

from __future__ import annotations

import logging
import time
import uuid

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .logging import metrics

log = logging.getLogger("auralis.http")


_PRIVATE_PREFIXES = (
    "/api/v1/auth",
    "/api/v1/me",
    "/api/v1/admin",
    "/api/v1/dm",
    "/api/v1/social",
    "/api/v1/session",
    "/api/v1/resolve",
    "/api/v1/prefetch",
    "/api/v1/stream",
    "/api/v1/recognize",
)
_STRIP_RESPONSE_HEADERS = ("x-powered-by", "via", "x-hf-space", "x-proxied-by")


class RequestContextMiddleware:
    """Zero-copy pure ASGI middleware avoiding BaseHTTPMiddleware body/task overhead."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = time.perf_counter()
        request_id = uuid.uuid4().hex[:12]
        has_auth_header = False
        for name, value in scope.get("headers", ()):
            if name == b"x-request-id" and value:
                request_id = value.decode("latin-1")[:64]
            elif name in (b"x-auth-token", b"authorization") and value:
                has_auth_header = True
        scope.setdefault("state", {})["request_id"] = request_id

        method = scope.get("method", "GET")
        path = scope.get("path", "/")
        status_code = 500
        is_private_path = path.startswith(_PRIVATE_PREFIXES)

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message.get("status", 200))
                elapsed_ms = (time.perf_counter() - started) * 1000
                headers = MutableHeaders(scope=message)
                headers["X-Request-Id"] = request_id
                headers["Server-Timing"] = f"app;dur={elapsed_ms:.1f}"
                for hidden in _STRIP_RESPONSE_HEADERS:
                    if hidden in headers:
                        del headers[hidden]
                # Guard Cloudflare edge caches when proxied via DNS / Tunnel:
                # never cache mutations, authenticated calls, or private endpoints.
                if method not in ("GET", "HEAD") or is_private_path or has_auth_header:
                    if "cache-control" not in headers:
                        headers["Cache-Control"] = "private, no-store"
                    if "cdn-cache-control" not in headers:
                        headers["CDN-Cache-Control"] = "no-store"
                elif status_code == 200 and "cache-control" in headers and "cdn-cache-control" not in headers:
                    cc = headers["cache-control"].lower()
                    if "public" in cc and "no-store" not in cc and "private" not in cc:
                        headers["CDN-Cache-Control"] = headers["cache-control"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            metrics.incr("http_requests")
            metrics.incr("http_errors")
            elapsed_ms = (time.perf_counter() - started) * 1000
            log.exception(
                "request failed",
                extra={"extra_fields": {
                    "id": request_id,
                    "method": method,
                    "path": path,
                    "ms": round(elapsed_ms, 1),
                }},
            )
            raise

        elapsed_ms = (time.perf_counter() - started) * 1000
        metrics.incr("http_requests")
        if status_code >= 500:
            metrics.incr("http_errors")
        metrics.observe("http_all", elapsed_ms / 1000)
        if path.startswith("/api/"):
            parts = path.split("/")
            metrics.observe(f"http:{parts[3] if len(parts) > 3 else 'root'}", elapsed_ms / 1000)
            if path != "/api/v1/healthz":
                level = logging.ERROR if status_code >= 500 else (logging.WARNING if status_code >= 400 else logging.INFO)
                log.log(
                    level,
                    "request",
                    extra={"extra_fields": {
                        "id": request_id,
                        "method": method,
                        "path": path,
                        "status": status_code,
                        "ms": round(elapsed_ms, 1),
                    }},
                )
