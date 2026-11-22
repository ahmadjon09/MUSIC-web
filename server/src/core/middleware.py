"""Request context: timing, Server-Timing, request ids and structured access logs."""

from __future__ import annotations

import logging
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from .logging import metrics

log = logging.getLogger("auralis.http")


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        started = time.perf_counter()
        request_id = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
        request.state.request_id = request_id
        try:
            response = await call_next(request)
        except Exception:
            metrics.incr("http_requests")
            metrics.incr("http_errors")
            elapsed_ms = (time.perf_counter() - started) * 1000
            log.exception(
                "request failed",
                extra={"extra_fields": {
                    "id": request_id,
                    "method": request.method,
                    "path": request.url.path,
                    "ms": round(elapsed_ms, 1),
                }},
            )
            raise
        elapsed_ms = (time.perf_counter() - started) * 1000
        metrics.incr("http_requests")
        if response.status_code >= 500:
            metrics.incr("http_errors")
        metrics.observe("http_all", elapsed_ms / 1000)
        response.headers["X-Request-Id"] = request_id
        response.headers["Server-Timing"] = f"app;dur={elapsed_ms:.1f}"
        if request.url.path.startswith("/api/"):
            metrics.observe(f"http:{request.url.path.split('/')[3] if len(request.url.path.split('/')) > 3 else 'root'}", elapsed_ms / 1000)
            if request.url.path not in ("/api/v1/healthz",):
                status = response.status_code
                level = logging.ERROR if status >= 500 else (logging.WARNING if status >= 400 else logging.INFO)
                log.log(
                    level,
                    "request",
                    extra={"extra_fields": {
                        "id": request_id,
                        "method": request.method,
                        "path": request.url.path,
                        "status": status,
                        "ms": round(elapsed_ms, 1),
                    }},
                )
        return response
