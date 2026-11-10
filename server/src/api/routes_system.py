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
from ..core.health import degraded_reasons, format_uptime, probe_upstream
from ..core.logging import metrics
from ..core.security import client_ip, verify_turnstile
from ..models.schemas import HealthResponse, Lyrics, SessionResponse, StatusCheck, StatusResponse, Track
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
    """Cheap liveness probe — never touches yt-dlp, SoundCloud or ffmpeg.

    It does report the *last observed* upstream outcome, so an operator can tell
    "the process is fine but SoundCloud is refusing our client_id" (empty
    catalogue, every list renders an empty state) apart from "the process is
    healthy and serving". Filling those fields costs nothing: they are written by
    whatever request touched SoundCloud last.
    """
    uptime = time.time() - services.started_at
    cache = services.audio.stats()
    # getattr: test doubles and future upstream replacements need not implement
    # diagnostics(); a missing probe is reported as "unknown", never a 500.
    probe = getattr(services.soundcloud, "diagnostics", None)
    soundcloud: dict[str, object] = (
        probe() if callable(probe) else {"available": False}
    )
    upstream: dict[str, object] = {"soundcloud": soundcloud}
    status = "ok"
    if int(cache["tracks_transcoding"]) > 50 or cache["disk_free"] < 200 * 1024**2:
        status = "degraded"
    if soundcloud.get("last_error"):
        status = "degraded"
    return HealthResponse(
        status=status,
        version=services.settings.version,
        environment=services.settings.environment,
        ytdlp_version=_ytdlp_version(),
        uptime_seconds=round(uptime, 1),
        audio_cache=cache,
        upstream=upstream,
    )


@router.get("/status", response_model=StatusResponse)
async def public_status(services: ServicesDep) -> StatusResponse:
    """What the status page shows, and nothing an operator would not publish.

    Deliberately public: a status page that needs a session cannot report the one
    failure people care about (sessions not being issued). The payload carries
    component health and an observation window, never hosts, paths or versions of
    anything but this API.
    """
    healthy = probe_upstream(services)
    reasons = degraded_reasons(services)
    services.health.record(healthy)
    uptime = time.time() - services.started_at

    checks = [
        StatusCheck(name="API", ok=True, detail="Answering requests"),
        StatusCheck(
            name="Catalogue",
            ok=healthy,
            detail="Upstream responding" if healthy else "Upstream failing; lists may be empty",
        ),
        StatusCheck(
            name="Playback",
            ok=not reasons,
            detail="Transcoding and streaming normally" if not reasons else "; ".join(reasons),
        ),
    ]
    return StatusResponse(
        status="degraded" if reasons or not healthy else "ok",
        version=services.settings.version,
        uptime_seconds=round(uptime, 1),
        uptime_human=format_uptime(uptime),
        window=services.health.snapshot(),
        checks=checks,
        checked_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    )


@router.get("/diagnostics/catalog", response_model=dict)
async def catalog_diagnostics(services: ServicesDep, client: ClientDep) -> dict[str, Any]:
    """One call that answers "why am I seeing no tracks?".

    Runs the same three upstream paths the home page uses (trending chart, one
    genre search, the client_id bootstrap) and reports what each returned instead
    of hiding a failure behind an empty list. Requires a session like any other
    catalogue route; the payload contains counts and error strings only.
    """
    checks: dict[str, Any] = {}
    sc = services.soundcloud

    async def probe(name: str, coro_factory) -> None:
        started = time.perf_counter()
        try:
            value = await coro_factory()
        except Exception as exc:  # noqa: BLE001 - this endpoint reports, never raises
            checks[name] = {
                "ok": False,
                "error": f"{type(exc).__name__}: {str(exc)[:200]}",
                "ms": round((time.perf_counter() - started) * 1000, 1),
            }
            return
        count = len(value) if isinstance(value, list) else (1 if value else 0)
        checks[name] = {
            "ok": count > 0,
            "items": count,
            "ms": round((time.perf_counter() - started) * 1000, 1),
        }

    await probe("client_id", lambda: sc.client_id())
    await probe("charts", lambda: sc.chart_trending(limit=5))
    await probe("search", lambda: sc.search_tracks("lofi", limit=5))

    ok = all(check["ok"] for check in checks.values())
    probe_upstream = getattr(sc, "diagnostics", None)
    return {
        "ok": ok,
        "checked_at": int(time.time()),
        "ytdlp_version": _ytdlp_version(),
        "upstream": probe_upstream() if callable(probe_upstream) else {},
        "checks": checks,
        "verdict": (
            "Upstream is returning tracks."
            if ok
            else "At least one upstream path returned nothing — see checks and upstream.last_error."
        ),
    }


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
