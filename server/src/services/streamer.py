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
            timeout_s = max(0.5, float(self.settings.streamer_timeout_seconds))
            self._http = httpx.AsyncClient(
                timeout=httpx.Timeout(timeout_s, connect=min(timeout_s, 2.5)),
                limits=httpx.Limits(max_connections=8, keepalive_expiry=60.0),
                follow_redirects=True,
            )
        return self._http

    def _healthy(self, payload: object) -> bool:
        """A `/healthz` body that says the streamer can actually serve audio."""
        if not isinstance(payload, dict) or payload.get("status") != "ok":
            return False
        # A healthy empty cache is still useful: its first request is proxied to
        # the API while the streamer fills its disk for subsequent listeners.
        return isinstance(payload.get("cache"), dict)

    def _note_failure(self, reason: str) -> None:
        now = time.monotonic()
        if now - self._last_warning > 60:
            self._last_warning = now
            log.warning(
                "streamer health check failed; stream URLs fall back to this process",
                extra={"extra_fields": {"base": self.base, "reason": reason}},
            )

    async def health_payload(self, *, timeout: float | None = None) -> dict | None:
        """Fetch the second server's safe operational snapshot, if it responds."""
        if not self.base:
            return None
        effective_timeout = (
            timeout if timeout is not None else max(float(self.settings.streamer_timeout_seconds), 5.0)
        )
        try:
            client = await self._client()
            response = await client.get(f"{self.base}/healthz", timeout=effective_timeout)
            if response.status_code != 200:
                self._ok = False
                self._checked_at = time.monotonic()
                self._note_failure(f"http_{response.status_code}")
                return None
            payload = response.json()
            if isinstance(payload, dict) and self._healthy(payload):
                self._ok = True
                self._checked_at = time.monotonic()
                return payload
            self._ok = False
            self._checked_at = time.monotonic()
            self._note_failure("unhealthy_payload")
            return None
        except Exception as exc:  # noqa: BLE001 - unavailable is a normal failover condition
            self._ok = False
            self._checked_at = time.monotonic()
            self._note_failure(type(exc).__name__)
            return None

    async def _probe(self) -> bool:
        return await self.health_payload(timeout=float(self.settings.streamer_timeout_seconds)) is not None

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
            await self._probe()
        return self._ok

    def stream_url(self, track_id: str, sid: str, expires: int, sig: str) -> str | None:
        """The streamer's public address for this ticket, when it is configured."""
        if not self.base:
            return None
        return f"{self.public}/stream/{track_id}?s={sid}&exp={expires}&sig={sig}"

    async def close(self) -> None:
        if self._http is not None and not self._http.is_closed:
            await self._http.aclose()
