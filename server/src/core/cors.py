"""CORS driven by the same origin policy the API itself enforces.

The origin policy in ``security.OriginPolicy`` guards which pages may spend the
API; CORS is what makes the browser able to send the request at all. Both read
the same compiled allow-list, so a page can never pass one check and fail the
other — which is exactly the failure mode where ``/session`` answers 200 while
every catalogue call answers 403.

Two details are deliberate:

* **Stream URLs are read by ``<audio>``**, which follows redirects and sends no
  custom headers, so ``/stream`` must answer ``Access-Control-Allow-Origin`` for
  the media request itself — that is why the header is applied to every route
  rather than only to ``/api/v1``.
* ``Range`` and ``If-Range`` are exposed so the player can read ``Content-Range``
  and decide whether a seek needs a new request.
"""

from __future__ import annotations

from starlette.datastructures import MutableHeaders
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .config import Settings
from .security import OriginPolicy


class CorsMiddleware:
    """Minimal, dependency-free CORS layer backed by ``OriginPolicy``.

    Written by hand rather than using ``CORSMiddleware`` because the allow-list
    already exists in settings as normalised origins and because preflights must
    be answered *before* session auth, which the auth dependency would otherwise
    reject with 401 and break every non-simple request.
    """

    PREFLIGHT_HEADERS = (
        "authorization,content-type,x-session-token,x-turnstile-token,"
        "x-auth-token,x-device-id,x-auralis-quality,if-none-match,range,if-range"
    )
    EXPOSE_HEADERS = (
        "content-range,accept-ranges,content-length,etag,retry-after,"
        "x-request-id,x-auralis-source,x-auralis-quality"
    )

    def __init__(self, app: ASGIApp, *, settings: Settings) -> None:
        self.app = app
        # A preflight is the browser asking permission, not the API granting it:
        # answer preflights from any origin that would pass the gate, and never
        # from an origin the gate would then reject with 403.
        self.policy = OriginPolicy.from_settings(settings)

    def _allowed(self, origin: str | None) -> bool:
        if not origin:
            return False
        return self.policy.matches(origin)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request = Request(scope)
        headers = request.headers
        origin = headers.get("origin")

        # A preflight is answered here and never reaches routing or auth.
        if request.method == "OPTIONS" and headers.get("access-control-request-method"):
            if self._allowed(origin):
                await send(
                    {
                        "type": "http.response.start",
                        "status": 204,
                        "headers": [
                            (b"access-control-allow-origin", str(origin).encode()),
                            (b"access-control-allow-methods", b"GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS"),
                            (b"access-control-allow-headers", self.PREFLIGHT_HEADERS.encode()),
                            (b"access-control-max-age", b"86400"),
                            (b"vary", b"Origin, Access-Control-Request-Headers"),
                        ],
                    }
                )
                await send({"type": "http.response.body", "body": b""})
                return
            await send({"type": "http.response.start", "status": 403, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return

        allow = self._allowed(origin)

        async def send_with_cors(message: Message) -> None:
            if message["type"] == "http.response.start" and allow:
                out = MutableHeaders(scope=message)
                out["access-control-allow-origin"] = str(origin)
                out["access-control-expose-headers"] = self.EXPOSE_HEADERS
                out["vary"] = "Origin"
            await send(message)

        await self.app(scope, receive, send_with_cors)
