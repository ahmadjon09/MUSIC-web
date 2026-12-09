"""The optional Rust streamer in front of the audio bytes (``rust/streamer``).

Why it exists: serving a Range request costs this process an event-loop turn,
a file read and a socket write per 128 KB chunk. Hundreds of listeners at once
are exactly the load a second, purpose-built service absorbs better. So:

* ``resolve`` asks this client whether the streamer is answering; when it is,
  the ticket it hands the browser points at the streamer, and this process is
  never touched for audio again.
* The check is one cheap ``GET /healthz`` with a short timeout, remembered for
  ``streamer_recheck_seconds`` — a resolve must not wait on a sick service.
* When the streamer is unreachable, times out or answers anything but ``ok``,
  the ticket points at this process instead. Playback continues on the origin;
  the listener cannot tell the difference.

The signature the streamer verifies is the same HMAC this module's callers
already compute (``core.security.stream_signature``), so the streamer can
decide locally whether a link is valid without asking anyone.
"""

from __future__ import annotations

import asyncio
import logging
import time

import httpx

from ..core.config import Settings, get_settings

log = logging.getLogger("auralis.streamer")


class StreamerClient:
    """Health-checked chooser between the streamer's address and this process's."""

    def __init__(self, settings: Settings | None = None, *, http: httpx.AsyncClient | None = None) -> None:
        self.settings = settings or get_settings()
        self.base = self.settings.streamer_base_url.rstrip("/")
        self.public = (self.settings.streamer_public_url or self.settings.streamer_base_url).rstrip("/")
        self._http = http
        self._ok = False
        self._checked_at = 0.0
        self._lock = asyncio.Lock()
        self._last_warning = 0.0

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None or self._http.is_closed:
            self._http = httpx.AsyncClient(
                timeout=httpx.Timeout(self.settings.streamer_timeout_seconds),
                limits=httpx.Limits(max_connections=8),
            )
        return self._http

    def _healthy(self, payload: object) -> bool:
        """A `/healthz` body that says the streamer can actually serve audio."""
        if not isinstance(payload, dict) or payload.get("status") != "ok":
            return False
        cache = payload.get("cache")
        if not isinstance(cache, dict):
            return False  # an old build: no idea what its disk looks like
        # Zero cached bytes means every request is a cold miss. Sending listeners
        # there buys nothing and costs a two-hop wait: this process is the origin.
        return int(cache.get("bytes") or 0) > 0

    async def _probe(self) -> bool:
        try:
            client = await self._client()
            response = await client.get(f"{self.base}/healthz")
            if response.status_code != 200:
                return False
            return self._healthy(response.json())
        except Exception:  # noqa: BLE001 - any failure means "play from this process"
            return False

    async def available(self) -> bool:
        """True when the streamer should be handed the next stream URL.

        One probe per ``streamer_recheck_seconds`` when healthy, per five seconds
        when not; concurrent resolves share the in-flight probe.
        """
        now = time.monotonic()
        ttl = self.settings.streamer_recheck_seconds if self._ok else 5.0
        if now - self._checked_at < ttl:
            return self._ok
        async with self._lock:
            if time.monotonic() - self._checked_at < ttl:
                return self._ok
            self._ok = await self._probe()
            self._checked_at = time.monotonic()
            if not self._ok and time.monotonic() - self._last_warning > 60:
                self._last_warning = time.monotonic()
                log.warning(
                    "streamer unhealthy or not warmed; stream URLs point at this process",
                    extra={"extra_fields": {"base": self.base}},
                )
        return self._ok

    def stream_url(self, track_id: str, sid: str, expires: int, sig: str) -> str | None:
        """The streamer's public address for this ticket, when it is configured."""
        if not self.base:
            return None
        return f"{self.public}/stream/{track_id}?s={sid}&exp={expires}&sig={sig}"

    async def close(self) -> None:
        if self._http is not None and not self._http.is_closed:
            await self._http.aclose()
