"""Session creation, health, lyrics and internal metrics."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Request
from starlette.concurrency import run_in_threadpool

from ..core.config import get_settings
from ..core.errors import InvalidRequest, SessionRequired
from ..core.logging import metrics
from ..core.security import client_ip, verify_turnstile
from ..models.schemas import HealthResponse, Lyrics, SessionResponse, Track
from ..services.soundcloud import validate_id
from .deps import ClientDep, ServicesDep, require_origin_header

log = logging.getLogger("auralis.system")

router = APIRouter()


def _ytdlp_version() -> str:
    try:
        import yt_dlp

        return yt_dlp.version.__version__
    except Exception:  # noqa: BLE001
        return "unknown"


@router.post("/session", response_model=SessionResponse)
async def create_session(request: Request, services: ServicesDep) -> SessionResponse:
    """Exchange a Turnstile token (when configured) for a short-lived session."""
    settings = services.settings
    ip = client_ip({k.lower(): v for k, v in request.headers.items()},
                   request.client.host if request.client else None)

    try:
        payload = await request.json()
    except ValueError:
        payload = {}
    token = str((payload or {}).get("turnstile_token") or "")
    if settings.turnstile_secret and not token:
        raise InvalidRequest("A Turnstile token is required.")

    verified = False
    if settings.turnstile_secret:
        ok, codes = await verify_turnstile(settings, token, ip)
        if not ok:
            log.warning("turnstile rejected", extra={"extra_fields": {"codes": codes}})
            raise InvalidRequest("Human verification failed. Reload and try again.")
        verified = True

    user_agent = request.headers.get("user-agent", "")
    token_value, session = services.sessions.issue(ip, user_agent, verified=verified)
    metrics.incr("sessions_issued")
    return SessionResponse(
        token=token_value, expires_at=session.expires_at, verified=session.verified, ttl=session.ttl
    )


@router.get("/healthz", response_model=HealthResponse)
async def healthz(services: ServicesDep) -> HealthResponse:
    """Cheap liveness probe — never touches yt-dlp, SoundCloud or ffmpeg."""
    uptime = time.time() - services.started_at
    cache = services.audio.stats()
    status = "ok"
    if int(cache["tracks_transcoding"]) > 50 or cache["disk_free"] < 200 * 1024**2:
        status = "degraded"
    return HealthResponse(
        status=status,
        version=services.settings.version,
        environment=services.settings.environment,
        ytdlp_version=_ytdlp_version(),
        uptime_seconds=round(uptime, 1),
        audio_cache=cache,
    )


@router.get("/lyrics/{track_id}", response_model=Lyrics)
async def lyrics(services: ServicesDep, client: ClientDep, track_id: str) -> Lyrics:
    track_id = validate_id(track_id)
    track_payload = await services.soundcloud.get_track(track_id)
    track = Track(**track_payload)
    head = await services.audio.read_head(track_id)
    result = await services.lyrics.get(
        track_id,
        title=track.title,
        artist=track.artist.username,
        duration_ms=track.duration_ms,
        audio_head=head,
    )
    return Lyrics(**result)


@router.get("/internal/metrics", response_model=dict)
async def internal_metrics(
    services: ServicesDep,
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    """Protected operational metrics. Requires the configured bearer token."""
    expected = services.settings.internal_metrics_token
    if not expected:
        raise SessionRequired("Metrics are disabled: set INTERNAL_METRICS_TOKEN.")
    supplied = ""
    if authorization and authorization.lower().startswith("bearer "):
        supplied = authorization[7:].strip()
    if supplied != expected:
        raise SessionRequired("Invalid metrics token.")
    snapshot = metrics.snapshot()
    snapshot["audio"] = services.audio.stats()
    snapshot["sessions"] = services.sessions.count()
    return snapshot
