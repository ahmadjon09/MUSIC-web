"""Shared FastAPI dependencies: services, sessions, origin checks, rate limits."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Annotated

from fastapi import Depends, Header, Request

from ..core.blocklist import Blocklist, load_blocklist
from ..core.blocklist import default_path as default_blocklist_path
from ..core.config import Settings, get_settings
from ..core.errors import ForbiddenOrigin, SessionRequired
from ..core.health import HealthWindow
from ..core.ratelimit import ByteBudget, ConcurrencyGuard, TokenBucketLimiter
from ..core.security import OriginPolicy, Session, SessionStore, client_ip
from ..services.audio import AudioCache
from ..services.lyrics import LyricsService
from ..services.recognize import Recognizer
from ..services.soundcloud import SoundCloudClient

log = logging.getLogger("auralis.origin")


@dataclass
class Services:
    """Process-wide singletons, created once in the app factory."""

    settings: Settings
    soundcloud: SoundCloudClient
    audio: AudioCache
    lyrics: LyricsService
    recognizer: Recognizer
    sessions: SessionStore
    session_limiter: TokenBucketLimiter
    ip_limiter: TokenBucketLimiter
    search_limiter: TokenBucketLimiter
    recognize_limiter: TokenBucketLimiter
    stream_limiter: TokenBucketLimiter
    byte_budget: ByteBudget
    stream_concurrency: ConcurrencyGuard
    started_at: float
    blocklist: Blocklist = field(default_factory=Blocklist)
    health: HealthWindow = field(default_factory=HealthWindow)

    @classmethod
    def create(cls, settings: Settings) -> "Services":
        return cls(
            settings=settings,
            soundcloud=SoundCloudClient(settings),
            audio=AudioCache(settings),
            lyrics=LyricsService(settings),
            recognizer=Recognizer(settings),
            sessions=SessionStore(settings),
            session_limiter=TokenBucketLimiter(settings.rate_session),
            ip_limiter=TokenBucketLimiter(settings.rate_ip),
            search_limiter=TokenBucketLimiter(settings.rate_search),
            recognize_limiter=TokenBucketLimiter(settings.rate_recognize),
            stream_limiter=TokenBucketLimiter(settings.rate_stream),
            # 3 GB/hour per IP: generous for listening, hostile to catalog ripping.
            byte_budget=ByteBudget(3 * 1024**3, window_seconds=3600),
            stream_concurrency=ConcurrencyGuard(4),
            blocklist=load_blocklist(settings.blocklist_path or default_blocklist_path()),
            started_at=time.time(),
        )


def get_services(request: Request) -> Services:
    services = getattr(request.app.state, "services", None)
    if services is None:  # pragma: no cover - only if lifespan was bypassed
        services = Services.create(get_settings())
        request.app.state.services = services
    return services


ServicesDep = Annotated[Services, Depends(get_services)]


@dataclass
class ClientContext:
    ip: str
    user_agent: str
    origin: str | None
    session: Session


def _headers_dict(request: Request) -> dict[str, str]:
    return {k.lower(): v for k, v in request.headers.items()}


def client_meta(request: Request) -> tuple[str, str, str | None]:
    headers = _headers_dict(request)
    ip = client_ip(headers, request.client.host if request.client else None)
    return ip, headers.get("user-agent", ""), headers.get("origin")


def require_origin_header(
    request: Request,
    services: ServicesDep,
    origin: Annotated[str | None, Header()] = None,
    referer: Annotated[str | None, Header()] = None,
) -> None:
    """Browsers cannot forge Origin; scripts must pay to spoof it.

    The refusal names the offending origin (and the allow-list size) in the log
    and in the error detail, because "403 on every endpoint while /session works"
    is otherwise indistinguishable from an auth bug.
    """
    policy = OriginPolicy.from_settings(services.settings)
    if policy.allows(origin, referer):
        return

    log.warning(
        "origin rejected",
        extra={"extra_fields": {
            "path": request.url.path,
            "origin": (origin or "")[:120],
            "referer": (referer or "")[:120],
            "allowed": len(policy.entries),
        }},
    )
    raise ForbiddenOrigin(
        "This origin is not allowed to use the API.",
        detail={
            "origin": (origin or referer or "")[:120],
            "hint": "Add the site's origin to ALLOWED_ORIGINS on the server.",
        },
    )


async def get_session(
    request: Request,
    services: ServicesDep,
    authorization: Annotated[str | None, Header()] = None,
    x_session: Annotated[str | None, Header(alias="X-Session-Token")] = None,
) -> Session:
    settings = services.settings
    ip, user_agent, _origin = client_meta(request)

    services.ip_limiter.check(ip)

    if not settings.require_session:
        return Session(sid="open", fingerprint="", issued_at=0, expires_at=0, verified=False)

    token = x_session or ""
    if not token and authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() == "bearer":
            token = value.strip()
    if not token:
        raise SessionRequired("Open a session first: POST /api/v1/session.")

    session = services.sessions.decode(token, ip, user_agent)
    services.session_limiter.check(session.sid)
    return session


async def client_context(
    request: Request,
    services: ServicesDep,
    session: Annotated[Session, Depends(get_session)],
) -> ClientContext:
    ip, user_agent, origin = client_meta(request)
    return ClientContext(ip=ip, user_agent=user_agent, origin=origin, session=session)


ClientDep = Annotated[ClientContext, Depends(client_context)]
