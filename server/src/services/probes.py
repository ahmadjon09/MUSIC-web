"""The checks the status page is built from.

Each probe exercises the real path a listener uses and returns
``(state, latency_ms, code)``: ``state`` is ``ok``, ``degraded`` (working, but on a
fallback or slowly) or ``down``; ``code`` is a short machine word kept in the
database for debugging and never shown to listeners.

Probes are cheap on purpose. The expensive ones run on a slower interval (see
``status_store.COMPONENTS``), reuse cached listings where a fresh fetch would add
nothing, and request at most a kilobyte of audio.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import time
from typing import TYPE_CHECKING

import httpx

from ..core.logging import safe_reason
from .audio import looks_like_mp3
from .status_store import DEGRADED, DOWN, OK, Probe

if TYPE_CHECKING:  # pragma: no cover
    from ..api.deps import Services

log = logging.getLogger("auralis.probes")

PROBE_TERM = "music"
SLOW_API_MS = 1000
SLOW_STREAMER_MS = 2500
SLOW_DB_MS = 250
ART_PROBE = ("Daft Punk", "Get Lucky")


def _ms(started: float) -> float:
    return (time.perf_counter() - started) * 1000


def build_probes(services: "Services", port: int) -> dict[str, Probe]:
    http = httpx.AsyncClient(timeout=httpx.Timeout(6.0, connect=2.0))
    base = f"http://127.0.0.1:{port}"

    async def api() -> tuple[str, float, str]:
        # A real request to our own socket: it measures the whole stack, including a
        # blocked event loop, which an in-process call would hide.
        started = time.perf_counter()
        try:
            response = await http.get(f"{base}/api/v1/healthz")
        except httpx.HTTPError as exc:
            return DOWN, _ms(started), type(exc).__name__
        ms = _ms(started)
        if response.status_code != 200:
            return DOWN, ms, f"http_{response.status_code}"
        return (OK if ms < SLOW_API_MS else DEGRADED), ms, "" if ms < SLOW_API_MS else "slow"

    async def search() -> tuple[str, float, str]:
        started = time.perf_counter()
        primary_task = asyncio.create_task(services.primary.probe()) if services.primary else None
        try:
            items, _cursor, _total = await services.discovery.search_tracks(PROBE_TERM, limit=3)
            discovery_ok = bool(items)
        except Exception as exc:  # noqa: BLE001
            log.warning("search probe secondary source failed", extra={"extra_fields": {"err": safe_reason(exc)}})
            discovery_ok = False
        primary_state, _pms, primary_code = await primary_task if primary_task else (DOWN, 0.0, "disabled")
        ms = _ms(started)
        if primary_state == OK:
            return OK, ms, ""
        if primary_state == DEGRADED or discovery_ok:
            return DEGRADED, ms, primary_code or "fallback"
        return DOWN, ms, primary_code or "no_results"

    async def primary_audio_ok() -> bool:
        primary = services.primary
        if primary is None or not primary.enabled:
            return False
        try:
            rows = await primary.search(PROBE_TERM)
            if not rows:
                return False
            async with primary.open_audio(rows[0].mp3_url, 0) as response:
                if response.status_code not in (200, 206):
                    log.warning(
                        "playback probe primary audio rejected",
                        extra={"extra_fields": {"status": response.status_code}},
                    )
                    return False
                async for chunk in response.aiter_bytes(1024):
                    return looks_like_mp3(chunk)
        except Exception as exc:  # noqa: BLE001
            log.warning("playback probe primary audio failed", extra={"extra_fields": {"err": safe_reason(exc)}})
            return False
        return False

    async def discovery_audio_ok() -> bool:
        if shutil.which("ffmpeg") is None:
            return False
        try:
            items, _cursor = await services.discovery.chart_trending(limit=3)
            if not items:
                return False
            resolved = await services.discovery.resolve_stream(str(items[0]["id"]))
            return bool(resolved.get("hls_url"))
        except Exception as exc:  # noqa: BLE001
            log.warning("playback probe secondary audio failed", extra={"extra_fields": {"err": safe_reason(exc)}})
            return False

    async def playback() -> tuple[str, float, str]:
        started = time.perf_counter()
        stats = services.audio.stats()
        low_disk = int(stats.get("disk_free", 1 << 40)) < 200 * 1024 * 1024
        if await primary_audio_ok():
            return (DEGRADED if low_disk else OK), _ms(started), "low_disk" if low_disk else ""
        if await discovery_audio_ok():
            return DEGRADED, _ms(started), "fallback"
        return DOWN, _ms(started), "no_audio"

    async def discovery() -> tuple[str, float, str]:
        started = time.perf_counter()
        try:
            items, _cursor = await services.discovery.chart_trending(limit=5)
            if items:
                return OK, _ms(started), ""
        except Exception as exc:  # noqa: BLE001
            code = getattr(exc, "code", type(exc).__name__)
        else:
            code = "empty"
        if services.catalog is not None:
            try:
                items, _cursor = await services.catalog.chart(limit=5)
                if items:
                    return DEGRADED, _ms(started), f"fallback_{code}"
            except Exception:  # noqa: BLE001
                pass
        return DOWN, _ms(started), str(code)

    async def artwork() -> tuple[str, float, str]:
        started = time.perf_counter()
        if services.artwork is None:
            return DOWN, 0.0, "disabled"
        found = await services.artwork._lookup_track_url(*ART_PROBE, "sm")  # noqa: SLF001
        # Placeholders still render when lookups fail, so this is degraded, not down.
        return (OK, _ms(started), "") if found else (DEGRADED, _ms(started), "lookup_failed")

    async def streamer() -> tuple[str, float, str]:
        started = time.perf_counter()
        if services.streamer is None:
            return DOWN, _ms(started), "not_configured"
        payload = await services.streamer.health_payload()
        elapsed = _ms(started)
        if payload is None:
            return DOWN, elapsed, "unavailable"
        return (OK if elapsed < SLOW_STREAMER_MS else DEGRADED), elapsed, "" if elapsed < SLOW_STREAMER_MS else "slow"

    async def accounts() -> tuple[str, float, str]:
        started = time.perf_counter()
        if services.db is None:
            return DOWN, 0.0, "disabled"
        try:
            await services.db.ping()
        except Exception as exc:  # noqa: BLE001
            return DOWN, _ms(started), type(exc).__name__
        ms = _ms(started)
        return (OK if ms < SLOW_DB_MS else DEGRADED), ms, "" if ms < SLOW_DB_MS else "slow"

    return {
        "api": api, "search": search, "playback": playback,
        "discovery": discovery, "artwork": artwork, "accounts": accounts,
        "streamer": streamer,
    }
