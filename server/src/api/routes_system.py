"""Session creation, health, lyrics and internal metrics."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Annotated, Any

from fastapi import APIRouter, Header, Request, Response

from ..core.errors import InvalidRequest, SessionRequired
from ..core.libraries import extractor_version
from ..core.logging import metrics
from ..core.security import client_ip, verify_turnstile
from ..models.schemas import HealthResponse, Lyrics, SessionResponse, Track
from ..services.catalog.ids import validate_track_id
from .deps import CatalogDep, ClientDep, ServicesDep

log = logging.getLogger("auralis.system")

router = APIRouter()


def _engine_version() -> str:
    return extractor_version()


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


def _count(value: Any) -> int:
    """How many items a probe returned: a list, an ``(items, cursor, ...)`` tuple, or a scalar."""
    if isinstance(value, tuple) and value and isinstance(value[0], list):
        return len(value[0])
    if isinstance(value, (list, tuple)):
        return len(value)
    return 1 if value else 0


_SAFE_PRIMARY_ERRORS = frozenset({
    "blocked",
    "geo_blocked",
    "rate_limited",
    "timeout",
    "source_unavailable",
    "source_blocked",
    "unavailable",
    "breaker_open",
    "unsafe_url",
    "no_rows",
    "layout_drift",
})
_SAFE_HTTP_CODE = re.compile(r"http_[45]\d\d")


def _safe_primary_error(raw: object) -> str | None:
    if not raw:
        return None
    code = str(raw).lower()
    if code in _SAFE_PRIMARY_ERRORS or _SAFE_HTTP_CODE.fullmatch(code):
        return code
    return "unavailable"


def _catalogue_health(services: Any) -> dict[str, object]:
    """What /healthz may say about the sources: states and short codes, never
    addresses, hosts or exception text."""
    # getattr: test doubles need not implement diagnostics(); a missing probe is
    # reported as unavailable, never a 500.
    probe = getattr(services.discovery, "diagnostics", None)
    detail: dict[str, object] = probe() if callable(probe) else {"available": False}
    primary = services.primary.diagnostics() if services.primary is not None else {"enabled": False}
    # The specific cause (an auth refusal, a bad payload, a missing extractor) is for
    # operators and lives in the logs; the public payload only says whether it works.
    failing = bool(detail.get("last_error"))
    primary_enabled = bool(primary.get("enabled"))
    primary_breaker = primary.get("breaker")
    primary_error = _safe_primary_error(primary.get("last_error"))
    if primary_enabled and primary_breaker == "open" and not primary_error:
        primary_error = "unavailable"
    return {
        "available": not failing,
        "last_error": "unavailable" if failing else None,
        "last_ok_age_s": detail.get("last_ok_age_s"),
        "primary": {
            "enabled": primary_enabled,
            "layout": primary.get("strategy"),
            "breaker": primary_breaker,
            "last_error": primary_error,
        },
    }


@router.get("/healthz", response_model=HealthResponse)
async def healthz(services: ServicesDep) -> HealthResponse | Response:
    """Cheap liveness probe: never starts a transcode or a scrape.

    It does report the *last observed* source outcome, so an operator can tell
    "the process is fine but the catalogue is refusing our key" (empty lists
    everywhere) from "the process is healthy and serving". The fields are written
    by whatever request touched a source last, so filling them costs nothing.

    While the lifespan is shutting down the answer is 503: the process is alive
    but draining, and a supervisor must stop sending it traffic.
    """
    if services.draining:
        return Response(
            status_code=503,
            content='{"status":"draining"}',
            media_type="application/json",
        )
    uptime = time.time() - services.started_at
    cache = services.audio.stats()
    catalogue = _catalogue_health(services)
    primary_info = catalogue.get("primary") if isinstance(catalogue.get("primary"), dict) else {}
    status = "ok"
    if int(cache["tracks_transcoding"]) > 50 or cache["disk_free"] < 200 * 1024**2:
        status = "degraded"
    if catalogue.get("last_error") or (primary_info.get("enabled") and primary_info.get("last_error")):
        status = "degraded"
    return HealthResponse(
        status=status,
        version=services.settings.version,
        environment=services.settings.environment,
        engine_version=_engine_version(),
        uptime_seconds=round(uptime, 1),
        audio_cache=cache,
        upstream={"catalogue": catalogue},
    )


@router.get("/status")
async def public_status(services: ServicesDep) -> dict[str, Any]:
    """Public health summary without infrastructure details."""
    if services.draining:
        return {"status": "draining", "uptime_seconds": 0, "checked_at": time.time()}
    health = await healthz(services)
    return {"status": health.status, "uptime_seconds": health.uptime_seconds,
            "checked_at": time.time()}


@router.get("/diagnostics/catalog", response_model=dict)
async def catalog_diagnostics(services: ServicesDep, client: ClientDep) -> dict[str, Any]:
    """One call that answers "why am I seeing no tracks?".

    Runs the paths the home page uses (the chart, a genre search, the primary
    listing) and reports what each returned instead of hiding a failure behind an
    empty list. Requires a session like any other catalogue route. The payload is
    counts, timings and short codes only: no addresses and no exception text.
    """
    checks: dict[str, Any] = {}
    discovery = services.discovery

    async def probe(name: str, factory) -> None:
        started = time.perf_counter()
        try:
            value = await factory()
        except Exception as exc:  # noqa: BLE001 - this endpoint reports, never raises
            checks[name] = {
                "ok": False,
                "code": getattr(exc, "code", None) or "failed",
                "ms": round((time.perf_counter() - started) * 1000, 1),
            }
            return
        count = _count(value)
        checks[name] = {
            "ok": count > 0,
            "items": count,
            "ms": round((time.perf_counter() - started) * 1000, 1),
        }

    await probe("discovery_key", lambda: discovery.client_id())
    await probe("discovery_chart", lambda: discovery.chart_trending(limit=5))
    await probe("discovery_search", lambda: discovery.search_tracks("lofi", limit=5))
    if services.primary is not None and services.primary.enabled:
        await probe("primary_search", lambda: services.primary.search("music", fresh=True))

    ok = all(check["ok"] for check in checks.values())
    catalogue = _catalogue_health(services)
    return {
        "ok": ok,
        "checked_at": int(time.time()),
        "engine_version": _engine_version(),
        "upstream": {"catalogue": catalogue},
        "checks": checks,
        "verdict": (
            "Every source is returning tracks."
            if ok
            else "At least one source returned nothing; see checks and upstream.catalogue.last_error."
        ),
    }


@router.get("/lyrics/{track_id}", response_model=Lyrics)
async def lyrics(services: ServicesDep, client: ClientDep, catalog: CatalogDep, track_id: str) -> Lyrics:
    track_id = validate_track_id(track_id)
    track_payload = await catalog.get_track(track_id)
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
    if services.db is not None:
        snapshot["database"] = {"backend": services.db.backend}
    snapshot["sessions"] = services.sessions.count()
    if services.catalog is not None:
        snapshot["catalog"] = services.catalog.diagnostics()
    if services.artwork is not None:
        snapshot["artwork"] = services.artwork.diagnostics()
    return snapshot


@router.get("/internal/durable", response_model=dict)
async def durable_status(
    services: ServicesDep,
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    """Database backend status and ping check. Protected by INTERNAL_METRICS_TOKEN."""
    expected = services.settings.internal_metrics_token
    supplied = ""
    if authorization and authorization.lower().startswith("bearer "):
        supplied = authorization[7:].strip()
    if not expected or supplied != expected:
        raise SessionRequired("That endpoint needs the operator token.")
    db = services.db
    if db is None:
        return {"enabled": False}
    report = db.status()
    try:
        report["ping_ms"] = round(await asyncio.wait_for(db.ping(), 5.0), 2)
        report["reachable"] = True
    except Exception:  # noqa: BLE001
        report["reachable"] = False
    return report


@router.get("/uptime", response_model=dict)
async def uptime(services: ServicesDep, response: Response) -> dict[str, Any]:
    """The status page's data: 90 days of uptime, latency and incidents per component.

    Public and cacheable: it contains no addresses, counts or error text, only
    component names, states and numbers. The snapshot is memoised for 30 seconds so
    a busy status page costs one database read per half minute.
    """
    response.headers["Cache-Control"] = "public, max-age=30, stale-while-revalidate=120"
    store = services.status
    if store is None:
        return {"generated_at": int(time.time()), "retention_days": 90, "components": [], "incidents": [],
                "overall": {"state": "unknown", "message": "Collecting data", "uptime_90d": None}}
    return await store.public_snapshot()
