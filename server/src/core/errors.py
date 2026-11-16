"""Errors: one shape for every failure, stable machine codes, no stack traces to clients."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .logging import safe_reason

log = logging.getLogger("auralis.errors")


class AppError(Exception):
    """Base class for all domain errors.

    ``status`` is the HTTP status; ``code`` is a stable string the client may
    branch on; ``message`` is safe to show to a human.
    """

    status = 500
    code = "internal_error"

    def __init__(
        self,
        message: str = "Something went wrong.",
        *,
        status: int | None = None,
        code: str | None = None,
        headers: dict[str, str] | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        if status is not None:
            self.status = status
        if code is not None:
            self.code = code
        self.headers = headers or {}
        self.detail = detail or {}


class NotFound(AppError):
    status = 404
    code = "not_found"

    def __init__(self, message: str = "Not found.", **kw: Any) -> None:
        super().__init__(message, **kw)


class InvalidRequest(AppError):
    status = 400
    code = "invalid_request"


class ForbiddenOrigin(AppError):
    status = 403
    code = "forbidden_origin"


class SessionRequired(AppError):
    status = 401
    code = "session_required"


class SessionInvalid(AppError):
    status = 401
    code = "session_invalid"


class AuthRequired(AppError):
    """An account call without credentials."""

    status = 401
    code = "auth_required"


class AuthInvalid(AppError):
    """The account token is unknown, revoked or expired: the client should sign in again."""

    status = 401
    code = "auth_invalid"


class InvalidCredentials(AppError):
    status = 401
    code = "invalid_credentials"


class EmailTaken(AppError):
    status = 409
    code = "email_taken"


class AccountLocked(AppError):
    status = 429
    code = "account_locked"

    def __init__(self, retry_after: int = 900) -> None:
        super().__init__(
            "Too many failed attempts. Try again later.",
            headers={"Retry-After": str(retry_after)},
            detail={"retry_after": retry_after},
        )


class StreamLinkInvalid(AppError):
    status = 403
    code = "stream_link_invalid"


class RateLimited(AppError):
    status = 429
    code = "rate_limited"

    def __init__(self, retry_after: int = 30, message: str = "Too many requests. Slow down.") -> None:
        super().__init__(
            message,
            headers={"Retry-After": str(retry_after)},
            detail={"retry_after": retry_after},
        )
        self.retry_after = retry_after


class TrackUnavailable(AppError):
    status = 422
    code = "track_unavailable"


class DrmProtected(AppError):
    status = 422
    code = "drm_protected"

    def __init__(self, message: str = "This track is DRM-protected and cannot be played here.") -> None:
        super().__init__(message)


class UpstreamError(AppError):
    status = 502
    code = "upstream_error"


class UpstreamTimeout(AppError):
    status = 504
    code = "upstream_timeout"


class Overloaded(AppError):
    status = 503
    code = "overloaded"

    def __init__(self, retry_after: int = 5) -> None:
        super().__init__(
            "The server is at capacity. Retry shortly.",
            headers={"Retry-After": str(retry_after)},
            detail={"retry_after": retry_after},
        )


def error_payload(code: str, message: str, detail: dict[str, Any] | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"error": {"code": code, "message": message}}
    if detail:
        body["error"].update(detail)
    return body


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        fields = {
            "id": getattr(request.state, "request_id", None),
            "method": request.method,
            "path": request.url.path,
            "status": exc.status,
            "code": exc.code,
        }
        if exc.status >= 500:
            fields["reason"] = safe_reason(exc)
            log.error("api error", extra={"extra_fields": fields})
        elif exc.status in (400, 403, 422, 429):
            log.warning("api error", extra={"extra_fields": fields})
        return JSONResponse(
            error_payload(exc.code, exc.message, exc.detail),
            status_code=exc.status,
            headers=exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(p) for p in first.get("loc", ()) if p != "body")
        message = f"Invalid parameter: {loc}" if loc else "Invalid request."
        log.warning(
            "request validation failed",
            extra={"extra_fields": {
                "id": getattr(request.state, "request_id", None),
                "method": request.method,
                "path": request.url.path,
                "status": 400,
                "field": loc or None,
            }},
        )
        return JSONResponse(
            error_payload("invalid_request", message), status_code=400
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {401: "session_required", 403: "forbidden", 404: "not_found", 405: "method_not_allowed"}.get(
            exc.status_code, "http_error"
        )
        if exc.status_code >= 500:
            log.error(
                "http error",
                extra={"extra_fields": {
                    "id": getattr(request.state, "request_id", None),
                    "method": request.method,
                    "path": request.url.path,
                    "status": exc.status_code,
                    "code": code,
                }},
            )
        detail = exc.detail if isinstance(exc.detail, str) else None
        return JSONResponse(
            error_payload(code, detail or "Request failed."), status_code=exc.status_code
        )

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        # Never leak internals; record the redacted traceback server-side.
        log.error(
            "unhandled exception",
            exc_info=(type(exc), exc, exc.__traceback__),
            extra={"extra_fields": {
                "id": getattr(request.state, "request_id", None),
                "method": request.method,
                "path": request.url.path,
                "status": 500,
                "reason": safe_reason(exc),
            }},
        )
        return JSONResponse(
            error_payload("internal_error", "An unexpected error occurred."), status_code=500
        )
