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
from ..core.db import Database
from ..core.errors import AuthRequired, ForbiddenOrigin, SessionRequired
from ..core.ratelimit import ByteBudget, ConcurrencyGuard, TokenBucketLimiter
from ..core.security import OriginPolicy, Session, SessionStore, client_ip
from ..services.accounts import AccountService, User
from ..services.artwork import ArtworkService
from ..services.audio import AudioCache
from ..services.catalog.catalog import Catalog
from ..services.catalog.directory import TrackDirectory
from ..services.catalog.primary import PrimarySource
from ..services.catalog.extended import ExtendedSource
from ..services.catalog.uz_sources import UzSourceAggregator
from ..services.catalog.recommend import Recommender
from ..services.discovery import DiscoveryClient, set_discovery_affinity
from ..services.dm import DMService
from ..services.feeds import FeedWorker
from ..services.imgbb import ImgBBService
from ..services.lyrics import LyricsService
from ..services.recognize import Recognizer
from ..services.social import SocialService
from ..services.status_store import ProbeRunner, StatusStore
from ..services.streamer import StreamerClient

log = logging.getLogger("auralis.origin")


@dataclass
class Services:
    """Process-wide singletons, created once in the app factory."""

    settings: Settings
    discovery: DiscoveryClient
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
    #: Set by the lifespan as it shuts down: /healthz turns 503 so a supervisor
    #: stops routing to this instance while it drains.
    draining: bool = False
    blocklist: Blocklist = field(default_factory=Blocklist)
    # Storage and the catalogue stack. All optional so a test can build ``Services``
    # with just the pieces it exercises; routes that need one raise a clean error.
    db: Database | None = None
    directory: TrackDirectory | None = None
    primary: PrimarySource | None = None
    catalog: Catalog | None = None
    recommender: Recommender | None = None
    feeds: FeedWorker | None = None
    social: SocialService | None = None
    dm: DMService | None = None
    artwork: ArtworkService | None = None
    accounts: AccountService | None = None
    auth_limiter: TokenBucketLimiter | None = None
    status: StatusStore | None = None
    probes: ProbeRunner | None = None
    imgbb: ImgBBService | None = None
    #: Present only when STREAMER_BASE_URL is set: the chooser between the Rust
    #: streamer's address and this process's own /stream.
    streamer: StreamerClient | None = None
    # Fire-and-forget tasks (prefetch warm-ups), held so they are not collected mid-flight.
    background: set = field(default_factory=set)

    @classmethod
    def create(cls, settings: Settings) -> "Services":
        db = Database.from_settings(settings)
        directory = TrackDirectory(db)
        discovery = DiscoveryClient(settings)
        primary = PrimarySource(settings)
        catalog = Catalog(settings, discovery=discovery, primary=primary, directory=directory)
        catalog.extended = ExtendedSource()
        catalog.uz = UzSourceAggregator()
        audio = AudioCache(settings)
        # The catalogue asks the cache for a file's real duration when a listing
        # never printed one (see Catalog._known_duration).
        catalog.audio = audio
        imgbb = ImgBBService(settings)
        accounts = AccountService(db, settings, imgbb=imgbb)
        status = StatusStore(db, settings)
        recommender = Recommender(catalog, accounts)
        social = SocialService(db, settings)
        dm = DMService(db, settings, imgbb=imgbb)
        return cls(
            settings=settings,
            discovery=discovery,
            audio=audio,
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
            stream_concurrency=ConcurrencyGuard(8),
            blocklist=load_blocklist(settings.blocklist_path or default_blocklist_path()),
            started_at=time.time(),
            db=db,
            directory=directory,
            primary=primary,
            catalog=catalog,
            recommender=recommender,
            feeds=FeedWorker(db, recommender),
            social=social,
            dm=dm,
            artwork=ArtworkService(settings, directory),
            accounts=accounts,
            auth_limiter=TokenBucketLimiter(settings.rate_auth),
            status=status,
            imgbb=imgbb,
            streamer=StreamerClient(settings) if settings.streamer_base_url else None,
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
        set_discovery_affinity("open")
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
    # Per-session affinity: keeps discovery client_id stable for this listener,
    # spreading rate-limit pressure across the pool.
    set_discovery_affinity(session.sid)
    return session


async def client_context(
    request: Request,
    services: ServicesDep,
    session: Annotated[Session, Depends(get_session)],
) -> ClientContext:
    ip, user_agent, origin = client_meta(request)
    return ClientContext(ip=ip, user_agent=user_agent, origin=origin, session=session)


ClientDep = Annotated[ClientContext, Depends(client_context)]


def _need(value, what: str):
    if value is None:  # pragma: no cover - only when a test builds a partial Services
        from ..core.errors import Overloaded

        raise Overloaded(5)
    return value


def get_catalog(services: ServicesDep) -> Catalog:
    return _need(services.catalog, "catalog")


CatalogDep = Annotated[Catalog, Depends(get_catalog)]


async def optional_user(
    services: ServicesDep,
    x_auth: Annotated[str | None, Header(alias="X-Auth-Token")] = None,
) -> User | None:
    """The signed-in account, or ``None``. A bad or expired token is treated as
    signed out here: browsing never fails because an account token went stale."""
    if not x_auth or services.accounts is None:
        return None
    user = await services.accounts.authenticate(x_auth.strip())
    if user is not None:
        set_discovery_affinity(f"user:{user.id}")
    return user


async def current_user(
    services: ServicesDep,
    x_auth: Annotated[str | None, Header(alias="X-Auth-Token")] = None,
) -> User:
    """The signed-in account, or a clean 401 the client uses to show the sign-in form."""
    if not x_auth:
        raise AuthRequired("Sign in to continue.")
    accounts = _need(services.accounts, "accounts")
    user = await accounts.require(x_auth.strip())
    set_discovery_affinity(f"user:{user.id}")
    return user


OptionalUserDep = Annotated["User | None", Depends(optional_user)]
UserDep = Annotated[User, Depends(current_user)]
