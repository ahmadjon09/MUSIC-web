"""Discovery catalogue client.

The secondary catalogue: charts, genre lists, related tracks, playlists and
artist pages. It feeds recommendations and fills lists the primary source cannot
(see ``catalog.py`` for how the two are merged). Two access paths, each used
where it is strongest:

* The catalogue's JSON API: every list and detail endpoint. Fast (0.2-1.1 s),
  cursor-paginated, rich objects. Requires a guest ``client_id``.
* The extractor library: only to resolve the playable HLS manifest as a
  fallback, and to obtain the guest ``client_id``.

The ``client_id`` is obtained the way the extractor does it (it caches one), then
reused directly. It is refreshed on 401/403.

Addresses come from ``core/endpoints.py``; nothing in this module names a vendor.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextvars
import json
import logging
import re
import time
from typing import Any, Iterable

import httpx

from ..core.config import Settings, get_settings
from ..core.endpoints import endpoint
from ..core.errors import DrmProtected, NotFound, UpstreamError, UpstreamTimeout
from ..core.libraries import extractor
from ..core.logging import safe_reason

log = logging.getLogger("auralis.discovery")

_GENRE_URN_SAFE = re.compile(r"^[a-z0-9\-]{2,40}$")
_DRM_MARKERS = ("drm protected", "this video is drm", "drm_protected")

# Artwork URLs end in a size token we can swap for CDN-resized variants.
_ARTWORK_SIZES = {
    "small": "t120x120",
    "medium": "t200x200",
    "large": "t500x500",
    "crop": "crop",
    "original": "original",
}


def artwork_variants(url: str | None) -> dict[str, str]:
    """Derive CDN image variants from an artwork URL, safely."""
    if not url:
        return {}
    base = url
    for token in ("-large", "-t500x500", "-crop", "-t300x300", "-t200x200", "-t120x120", "-tiny", "-small", "-badge", "-mini"):
        if base.endswith(f"{token}.jpg"):
            base = base[: -len(f"{token}.jpg")]
            break
    if base.endswith(".jpg"):
        base = base[: -len(".jpg")]
    out: dict[str, str] = {}
    for label, token in _ARTWORK_SIZES.items():
        out[label] = f"{base}-{token}.jpg"
    return out


def upgrade_artwork(url: str | None, size: str = "t500x500") -> str | None:
    if not url:
        return None
    for token in ("-large", "-t120x120", "-t200x200", "-t300x300", "-t500x500", "-crop", "-tiny", "-small", "-mini", "-badge"):
        if url.endswith(f"{token}.jpg"):
            return f"{url[: -len(f'{token}.jpg')]}-{size}.jpg"
    if url.endswith(".jpg"):
        return f"{url[:-4]}-{size}.jpg"
    return url


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _iso(created: str | None) -> str | None:
    if not created:
        return None
    return created if "T" in created else f"{created}T00:00:00Z"


class DiscoveryError(UpstreamError):
    """A catalogue failure raised outside the JSON API request path.

    Subclasses ``UpstreamError`` on purpose: an upstream fault must reach the
    client as a 502 with a machine code, never as an opaque 500. (The client_id
    bootstrap runs in a thread pool, and before this it escaped as
    ``DiscoveryError`` straight into the catch-all handler.)
    """


class _SilentLogger:
    """Hand this to the extractor so it never writes to the console itself.

    Without a logger it prints its own errors to stderr, in its own words (site
    names, addresses), straight into the container log. Our log lines carry the
    event instead, in neutral terms.
    """

    def debug(self, msg: str) -> None:
        pass

    info = warning = error = debug


_SILENT = _SilentLogger()

# After a failed key bootstrap, answer "unavailable" straight away for this long
# instead of letting every request queue behind another blocking attempt. The
# background keeper retries; listeners get their fallback in microseconds, not seconds.
BOOTSTRAP_COOLDOWN = 20.0
# A forced refresh right after a successful one cannot produce a different key.
REFRESH_MIN_GAP = 5.0

_affinity_key: contextvars.ContextVar[str | None] = contextvars.ContextVar("discovery_affinity_key", default=None)


def set_discovery_affinity(key: str | None):
    """Bind the current async context to a stable discovery client_id slot."""
    return _affinity_key.set(key)


def reset_discovery_affinity(token) -> None:
    try:
        _affinity_key.reset(token)
    except Exception:
        pass


class DiscoveryClient:
    """Async façade over the discovery catalogue API with a shared pooled HTTP client."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._client: httpx.AsyncClient | None = None
        # Small client_id pool: spreads rate limits and gives per-key affinity.
        # Each slot is {"id": str|None, "ok_at": float|None, "failed_at": float|None, "lock": asyncio.Lock()}
        self._client_id_pool: list[dict[str, Any]] = []
        self._client_id_pool_size = 3
        self._client_id_pool_lock = asyncio.Lock()
        self._bootstrap_lock = asyncio.Lock()
        self._bootstrap_failed_at: float | None = None
        self._request_timeout = self.settings.upstream_timeout_seconds
        # Last observed upstream outcome. Surfaced on /healthz so "the empty
        # lists are the upstream's fault, not ours" needs one curl instead of a
        # log hunt. Never contains the client_id itself.
        self.last_status: int | None = None
        self.last_error: str | None = None
        self.last_ok_at: float | None = None

    # ------------------------------------------------------------------ transport
    async def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            limits = httpx.Limits(max_connections=64, max_keepalive_connections=32, keepalive_expiry=55)
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(self._request_timeout, connect=8.0),
                limits=limits,
                http2=True,
                follow_redirects=True,
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
                    "Accept": "application/json",
                    "Accept-Language": "en-US,en;q=0.9",
                },
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()

    # ------------------------------------------------------------------ client_id
    async def _ensure_pool(self) -> None:
        if self._client_id_pool:
            return
        async with self._client_id_pool_lock:
            if self._client_id_pool:
                return
            self._client_id_pool = [
                {"id": None, "ok_at": None, "failed_at": None, "lock": asyncio.Lock()}
                for _ in range(self._client_id_pool_size)
            ]

    def _slot_for_key(self, key: str | None) -> int:
        if not key or not self._client_id_pool:
            return 0
        # Stable affinity: same account/session tends to hit the same client_id slot.
        return sum(ord(ch) for ch in str(key)) % len(self._client_id_pool)

    async def _bootstrap_client_id(self) -> str:
        """Ask the extractor library for a guest client_id (it maintains this)."""
        loop = asyncio.get_running_loop()

        def _blocking() -> str | None:
            ydl = extractor().YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True, "logger": _SILENT})
            try:
                ydl.extract_info(f"{endpoint('DISCOVERY_SEARCH_PREFIX')}auralis", download=False)
            except Exception:  # noqa: BLE001 - the search result itself is irrelevant
                log.info("client_id warm search failed; reading the extractor cache directly")
            cached = ydl.cache.load(endpoint("DISCOVERY_CACHE_NAMESPACE"), "client_id")
            return str(cached) if cached else None

        try:
            cached = await loop.run_in_executor(None, _blocking)
        except Exception as exc:  # noqa: BLE001 - import/runtime failure of the extractor
            self.last_error = "extractor_unavailable"
            log.error("client_id bootstrap failed", extra={"extra_fields": {"err": safe_reason(exc)}})
            raise UpstreamError("The catalogue is temporarily unavailable.") from exc
        if not cached:
            self.last_error = "no_key"
            log.error(
                "client_id bootstrap returned nothing, so discovery calls cannot "
                "be signed and every discovery list will be empty. Usually the extractor "
                "is outdated or the upstream changed its site; the ExtractorKeeper retries in "
                "the background."
            )
            raise UpstreamError("The catalogue is temporarily unavailable.")
        return cached

    async def client_id(self, *, force: bool = False, key: str | None = None) -> str:
        """Return a guest client_id, with optional per-key affinity across a small pool."""
        await self._ensure_pool()
        slot = self._slot_for_key(key)
        entry = self._client_id_pool[slot]
        if entry["id"] and not force:
            return str(entry["id"])
        now = time.monotonic()
        if self._bootstrap_failed_at is not None and now - self._bootstrap_failed_at < BOOTSTRAP_COOLDOWN:
            if not force:
                for other in self._client_id_pool:
                    if other is not entry and other["id"]:
                        return str(other["id"])
            raise UpstreamError("The catalogue is temporarily unavailable.")
        async with self._bootstrap_lock:
            if entry["id"] and not force:
                return str(entry["id"])
            now = time.monotonic()
            if force and entry["id"] and entry["ok_at"] and now - entry["ok_at"] < REFRESH_MIN_GAP:
                return str(entry["id"])
            if self._bootstrap_failed_at is not None and now - self._bootstrap_failed_at < BOOTSTRAP_COOLDOWN:
                if not force:
                    for other in self._client_id_pool:
                        if other is not entry and other["id"]:
                            return str(other["id"])
                raise UpstreamError("The catalogue is temporarily unavailable.")
            try:
                new_id = await self._bootstrap_client_id()
            except UpstreamError:
                failed_at = time.monotonic()
                entry["failed_at"] = failed_at
                self._bootstrap_failed_at = failed_at
                if not force:
                    for other in self._client_id_pool:
                        if other is not entry and other["id"]:
                            return str(other["id"])
                raise
            entry["id"] = new_id
            entry["failed_at"] = None
            self._bootstrap_failed_at = None
            entry["ok_at"] = time.monotonic()
            log.info("discovery client_id acquired", extra={"extra_fields": {"slot": slot}})
            return str(entry["id"])

    # ------------------------------------------------------------------ catalogue API
    async def api(self, path: str, params: dict[str, Any] | None = None, *, retries: int = 2, key: str | None = None) -> Any:
        """GET <api>/<path>, refreshing the guest key once on auth failure."""
        params = {k: v for k, v in (params or {}).items() if v is not None}
        last_error: Exception | None = None
        affinity = key or _affinity_key.get()
        for attempt in range(retries + 1):
            cid = await self.client_id(force=attempt > 0, key=affinity)
            query = dict(params)
            query["client_id"] = cid
            url = f"{self.settings.discovery_api_base}/{path.lstrip('/')}"
            try:
                client = await self._http()
                response = await client.get(url, params=query)
            except httpx.TimeoutException as exc:
                last_error = exc
                if attempt >= retries:
                    self.last_error = "timeout"
                    log.warning(
                        "discovery catalogue timed out",
                        extra={"extra_fields": {"path": path, "attempts": attempt + 1}},
                    )
                    raise UpstreamTimeout("The catalogue took too long to answer.") from exc
                await asyncio.sleep(0.4 * (attempt + 1))
                continue
            except httpx.HTTPError as exc:
                last_error = exc
                if attempt >= retries:
                    self.last_error = type(exc).__name__
                    log.warning(
                        "discovery catalogue transport error",
                        extra={"extra_fields": {"path": path, "err": safe_reason(exc), "attempts": attempt + 1}},
                    )
                    raise UpstreamError("The catalogue is temporarily unavailable.") from exc
                await asyncio.sleep(0.4 * (attempt + 1))
                continue

            self.last_status = response.status_code
            if response.status_code in (401, 403):
                for entry in self._client_id_pool:
                    if entry.get("id") == cid:
                        entry["id"] = None
                        entry["ok_at"] = None
                self.last_error = f"auth_rejected_{response.status_code}"
                log.warning(
                    "discovery catalogue rejected the client_id; re-bootstrapping",
                    extra={"extra_fields": {"status": response.status_code, "path": path}},
                )
                last_error = UpstreamError("The catalogue is temporarily unavailable.")
                continue
            if response.status_code == 404:
                raise NotFound("That resource does not exist.")
            if response.status_code >= 500:
                self.last_error = f"status_{response.status_code}"
                last_error = UpstreamError("The catalogue is temporarily unavailable.")
                if attempt >= retries:
                    log.warning(
                        "discovery catalogue returned server error",
                        extra={"extra_fields": {"status": response.status_code, "path": path, "attempts": attempt + 1}},
                    )
                    raise last_error
                await asyncio.sleep(0.5 * (attempt + 1))
                continue
            if response.status_code >= 400:
                self.last_error = f"status_{response.status_code}"
                log.warning(
                    "discovery catalogue rejected request",
                    extra={"extra_fields": {"status": response.status_code, "path": path}},
                )
                raise UpstreamError("The catalogue is temporarily unavailable.")
            try:
                payload = response.json()
            except ValueError as exc:
                self.last_error = "bad_json"
                log.warning(
                    "discovery catalogue returned invalid json",
                    extra={"extra_fields": {"path": path}},
                )
                raise UpstreamError("The catalogue is temporarily unavailable.") from exc
            self.last_error = None
            self.last_ok_at = time.time()
            return payload
        raise last_error if isinstance(last_error, Exception) else UpstreamError("The catalogue is temporarily unavailable.")

    def diagnostics(self) -> dict[str, Any]:
        """Upstream health for /healthz — no network call, no secrets."""
        pool = self._client_id_pool or []
        return {
            "key_cached": any(bool(e.get("id")) for e in pool),
            "key_pool": sum(1 for e in pool if e.get("id")),
            "last_status": self.last_status,
            "last_error": self.last_error,
            "last_ok_age_s": (
                round(time.time() - self.last_ok_at, 1) if self.last_ok_at else None
            ),
        }

    async def api_or_none(self, path: str, params: dict[str, Any] | None = None) -> Any:
        try:
            return await self.api(path, params)
        except (NotFound, UpstreamError, UpstreamTimeout):
            return None

    # ------------------------------------------------------------------ normalisers
    def track(self, raw: dict[str, Any]) -> dict[str, Any]:
        """Canonical track object. Cheap, no extra network calls."""
        if not raw:
            raise NotFound("Track not found.")
        user = raw.get("user") or {}
        artwork = raw.get("artwork_url") or user.get("avatar_url")
        big = upgrade_artwork(artwork, "t500x500")
        variants = artwork_variants(artwork)
        publisher = raw.get("publisher_metadata") or {}
        title = raw.get("title") or "Untitled"
        artist_name = user.get("username") or publisher.get("artist") or "Unknown artist"
        duration_ms = _int(raw.get("full_duration") or raw.get("duration"))
        # DRM at metadata level: every rendition is an encrypted protocol
        # (ctr-/cbc-…). One clear rendition is enough to stay playable.
        transcodings = ((raw.get("media") or {}).get("transcodings")) or []
        protocols = [
            str(((item.get("format") or {}).get("protocol")) or "").lower()
            for item in transcodings
            if isinstance(item, dict)
        ]
        drm = bool(protocols) and all(
            p.startswith(("ctr-", "cbc-")) or "encrypted" in p for p in protocols
        )
        # playable folds in every list filter: blocked/unstreamable, DRM-only,
        # and over-length mixes (> MAX_TRACK_DURATION_MS). Unknown duration
        # (0) is kept — upstream does not always report it.
        playable = (
            bool(raw.get("streamable", True))
            and raw.get("policy") != "BLOCK"
            and not drm
            and (duration_ms == 0 or duration_ms <= self.settings.max_track_duration_ms)
        )
        return {
            "id": str(raw.get("id", "")),
            "title": title,
            "artist": {
                "id": str(user.get("id", "")),
                "username": artist_name,
                "permalink": user.get("permalink", ""),
                "avatar_url": upgrade_artwork(user.get("avatar_url"), "t200x200"),
                "verified": bool(user.get("verified") or user.get("verified_subscriber")),
            },
            "artwork": {
                "small": variants.get("small") or big,
                "medium": variants.get("medium") or big,
                "large": big,
                "crop": variants.get("crop") or big,
            },
            "duration_ms": duration_ms,
            "genre": (raw.get("genre") or "").strip() or None,
            "playable": playable,
            "drm": drm,
            "playback_count": _int(raw.get("playback_count")),
            "likes_count": _int(raw.get("likes_count")),
            "reposts_count": _int(raw.get("reposts_count")),
            "comment_count": _int(raw.get("comment_count")),
            "download_count": _int(raw.get("download_count")),
            "created_at": _iso(raw.get("created_at")),
            "display_date": _iso(raw.get("display_date")),
            "description": raw.get("description") or "",
            "tags": _split_tags(raw.get("tag_list")),
            "permalink_url": raw.get("permalink_url") or "",
            "license": raw.get("license"),
            "label": raw.get("label_name") or publisher.get("label"),
            "isrc": publisher.get("isrc"),
            "album": publisher.get("album_title") or publisher.get("release_title"),
            "waveform_url": raw.get("waveform_url"),
            "user_favorite": bool(raw.get("user_favorite")),
        }

    @staticmethod
    def _listable(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Drop tracks that must never be listed: blocked, DRM-only, >30 min.

        All of those are already folded into ``playable`` by ``track()``; a
        missing flag (older cached payloads) counts as playable.
        """
        return [t for t in items if t.get("playable", True)]

    def artist(self, raw: dict[str, Any]) -> dict[str, Any]:
        if not raw:
            raise NotFound("Artist not found.")
        return {
            "id": str(raw.get("id", "")),
            "username": raw.get("username") or raw.get("full_name") or "Unknown artist",
            "permalink": raw.get("permalink", ""),
            "avatar_url": upgrade_artwork(raw.get("avatar_url"), "t500x500"),
            "banner_url": None,
            "bio": (raw.get("description") or "").strip(),
            "followers_count": _int(raw.get("followers_count")),
            "followings_count": _int(raw.get("followings_count")),
            "track_count": _int(raw.get("track_count")),
            "playlist_count": _int(raw.get("playlist_count")),
            "likes_count": _int(raw.get("likes_count")),
            "reposts_count": _int(raw.get("reposts_count")),
            "verified": bool(raw.get("verified")),
            "city": raw.get("city") or None,
            "country_code": raw.get("country_code") or None,
            "created_at": _iso(raw.get("created_at")),
            "permalink_url": raw.get("permalink_url") or "",
        }

    def playlist(self, raw: dict[str, Any], *, include_tracks: bool = False) -> dict[str, Any]:
        if not raw:
            raise NotFound("Playlist not found.")
        user = raw.get("user") or {}
        artwork = raw.get("artwork_url") or user.get("avatar_url")
        payload: dict[str, Any] = {
            "id": str(raw.get("id", "")),
            "title": raw.get("title") or "Untitled playlist",
            "artist": {
                "id": str(user.get("id", "")),
                "username": user.get("username") or "Unknown",
                "permalink": user.get("permalink", ""),
                "avatar_url": upgrade_artwork(user.get("avatar_url"), "t200x200"),
                "verified": bool(user.get("verified")),
            },
            "artwork": upgrade_artwork(artwork, "t500x500"),
            "track_count": _int(raw.get("track_count")),
            "duration_ms": _int(raw.get("duration")),
            "created_at": _iso(raw.get("created_at") or raw.get("published_at")),
            "description": raw.get("description") or "",
            "genre": (raw.get("genre") or "").strip() or None,
            "likes_count": _int(raw.get("likes_count")),
            "reposts_count": _int(raw.get("reposts_count")),
            "is_album": bool(raw.get("is_album")),
            "permalink_url": raw.get("permalink_url") or "",
        }
        if include_tracks:
            payload["tracks"] = self._listable(
                [self.track(t) for t in (raw.get("tracks") or []) if t and t.get("kind") == "track" and t.get("title")]
            )
        return payload

    # ------------------------------------------------------------------ endpoints
    async def search_tracks(self, query: str, *, limit: int = 30, offset: int = 0) -> tuple[list[dict[str, Any]], str | None, int]:
        data = await self.api(
            "search/tracks",
            {"q": query, "limit": min(limit, 50), "offset": offset, "linked_partitioning": 1},
        )
        items = self._listable([self.track(t) for t in data.get("collection", []) if t])
        next_cursor = _cursor_from_next(data.get("next_href"), len(items) + offset)
        return items, next_cursor, _int(data.get("total_results"))

    async def search_artists(self, query: str, *, limit: int = 30, offset: int = 0) -> tuple[list[dict[str, Any]], str | None, int]:
        data = await self.api(
            "search/users",
            {"q": query, "limit": min(limit, 50), "offset": offset, "linked_partitioning": 1},
        )
        items = [self.artist(u) for u in data.get("collection", []) if u]
        next_cursor = _cursor_from_next(data.get("next_href"), len(items) + offset)
        return items, next_cursor, _int(data.get("total_results"))

    async def search_playlists(self, query: str, *, limit: int = 30, offset: int = 0) -> tuple[list[dict[str, Any]], str | None, int]:
        data = await self.api(
            "search/playlists",
            {"q": query, "limit": min(limit, 50), "offset": offset, "linked_partitioning": 1},
        )
        items = [self.playlist(p) for p in data.get("collection", []) if p]
        next_cursor = _cursor_from_next(data.get("next_href"), len(items) + offset)
        return items, next_cursor, _int(data.get("total_results"))

    async def get_track(self, track_id: str) -> dict[str, Any]:
        return self.track(await self.api(f"tracks/{track_id}"))

    async def get_tracks(self, ids: Iterable[str]) -> list[dict[str, Any]]:
        clean = [str(i) for i in ids if re.fullmatch(r"\d{1,20}", str(i))]
        if not clean:
            return []
        data = await self.api("tracks", {"ids": ",".join(clean[:50])})
        return self._listable([self.track(t) for t in data if t])

    async def get_artist(self, artist_id: str) -> dict[str, Any]:
        return self.artist(await self.api(f"users/{artist_id}"))

    async def artist_tracks(self, artist_id: str, *, limit: int = 24, offset: int = 0) -> tuple[list[dict[str, Any]], str | None]:
        data = await self.api(
            f"users/{artist_id}/tracks", {"limit": min(limit, 50), "offset": offset, "linked_partitioning": 1}
        )
        items = self._listable([self.track(t) for t in data.get("collection", []) if t])
        return items, _cursor_from_next(data.get("next_href"), len(items) + offset)

    async def related(self, track_id: str, *, limit: int = 12, offset: int = 0) -> tuple[list[dict[str, Any]], str | None]:
        data = await self.api(
            f"tracks/{track_id}/related", {"limit": min(limit, 50), "offset": offset, "linked_partitioning": 1}
        )
        items = self._listable([self.track(t) for t in data.get("collection", []) if t])
        return items, _cursor_from_next(data.get("next_href"), len(items) + offset)

    async def get_playlist(self, playlist_id: str) -> dict[str, Any]:
        raw = await self.api(f"playlists/{playlist_id}")
        if isinstance(raw, dict):
            raw = await self._hydrate_playlist(raw)
        return self.playlist(raw, include_tracks=True)

    async def _hydrate_playlist(self, raw: dict[str, Any]) -> dict[str, Any]:
        """Fill in the stub entries of a playlist.

        The API sends every track id of a playlist but only the first few as full
        objects; the rest are ``{"id", "kind"}`` stubs. Without this step a
        playlist page showed five real rows and a tail of "Untitled" ghosts, which
        is why playlists looked shallow. Stubs are fetched 50 at a time, in
        parallel, and keep their original order; ids that cannot be fetched are
        dropped rather than rendered empty.
        """
        entries = [t for t in (raw.get("tracks") or []) if isinstance(t, dict)]
        stub_ids = [str(t["id"]) for t in entries if t.get("id") and not t.get("title")]
        if not stub_ids:
            return raw
        batches = [stub_ids[i : i + 50] for i in range(0, len(stub_ids), 50)]
        pages = await asyncio.gather(
            *(self.api_or_none("tracks", {"ids": ",".join(batch)}) for batch in batches)
        )
        full: dict[str, dict[str, Any]] = {}
        for page in pages:
            for item in page if isinstance(page, list) else []:
                if isinstance(item, dict) and item.get("id") and item.get("title"):
                    full[str(item["id"])] = {**item, "kind": "track"}
        hydrated = [full.get(str(t.get("id")), t) if not t.get("title") else t for t in entries]
        return {**raw, "tracks": [t for t in hydrated if t.get("title")]}

    async def chart_trending(self, *, limit: int = 20, offset: int = 0) -> tuple[list[dict[str, Any]], str | None]:
        """Trending chart page, with a search fallback.

        ``charts`` is an undocumented endpoint: it has returned empty collections
        (and, historically, 404) for whole days while search stayed healthy. An
        empty homepage is indistinguishable from a broken deployment, so when the
        chart yields nothing the first page is rebuilt from a broad search and the
        substitution is logged once per call.
        """
        page = min(limit, 50)
        out: list[dict[str, Any]] = []
        try:
            data = await self.api("charts", {"kind": "trending", "limit": page, "offset": offset})
            for entry in (data.get("collection") or []) if isinstance(data, dict) else []:
                track = entry.get("track") if isinstance(entry, dict) else None
                if track:
                    out.append(self.track(track))
        except (NotFound, UpstreamError, UpstreamTimeout) as exc:
            log.warning(
                "trending chart unavailable; falling back to search",
                extra={"extra_fields": {"err": safe_reason(exc)}},
            )
        items = self._listable(out)
        if items:
            # A short page means upstream had nothing more to give.
            return items, (encode_cursor(offset + page) if len(items) >= page else None)
        if offset:
            return [], None
        fallback, _cursor = await self.search_tracks("music", limit=page)
        if fallback:
            log.info(
                "charts empty — serving search-derived trending list",
                extra={"extra_fields": {"n": len(fallback)}},
            )
        return fallback, (encode_cursor(page) if len(fallback) >= page else None)

    # ------------------------------------------------------------------ resolve
    async def _resolve_via_api(self, track_id: str) -> dict[str, Any] | None:
        """Fast path: mint the signed HLS manifest from the catalogue API (≈0.2 s).

        ``GET tracks/{id}`` exposes ``media.transcodings``; each transcoding URL,
        fetched with the same client_id, returns the signed playback manifest.
        Returns None when the shape is unfamiliar so the caller can fall back.
        """
        try:
            raw = await self.api(f"tracks/{track_id}")
        except (NotFound, UpstreamError, UpstreamTimeout):
            return None
        if not isinstance(raw, dict):
            return None
        policy = raw.get("policy")
        if policy == "BLOCK" or raw.get("streamable") is False:
            raise NotFound("This track is not streamable.")
        transcodings = ((raw.get("media") or {}).get("transcodings")) or []
        if not transcodings:
            return None
        for item in transcodings:
            protocol = str(((item.get("format") or {}).get("protocol")) or "").lower()
            if protocol.startswith(("ctr-", "cbc-")) or "encrypted" in protocol:
                # DRM-wrapped rendition: nothing playable here.
                raise DrmProtected()
        # Prefer AAC 160k, then 96k, then anything non-DRM.
        def rank(item: dict[str, Any]) -> tuple[int, int]:
            preset = str(item.get("preset") or "")
            protocol = str(((item.get("format") or {}).get("protocol")) or "").lower()
            quality = {"aac_160k": 0, "aac_96k": 1, "abr_sq": 2}.get(preset, 3)
            return (quality, 0 if protocol == "hls" else 1)

        best = sorted(transcodings, key=rank)[0]
        try:
            resolved = await self.api_url(str(best["url"]))
        except (NotFound, UpstreamError, UpstreamTimeout):
            return None
        if not isinstance(resolved, dict) or not resolved.get("url"):
            return None
        duration_ms = _int(raw.get("full_duration") or raw.get("duration"))
        ua = (await self._http()).headers.get("User-Agent", "Mozilla/5.0")
        return {
            "hls_url": resolved["url"],
            "http_headers": {"User-Agent": str(ua)},
            "ext": "m4a",
            "abr": 160 if best.get("preset") == "aac_160k" else 96,
            "protocol": "hls",
            "is_live": False,
            "duration_ms": duration_ms,
            "drm": False,
        }

    async def api_url(self, url: str) -> Any:
        """GET an absolute catalogue API URL with the guest key appended."""
        if not url.startswith(self.settings.discovery_api_base):
            raise UpstreamError("The catalogue is temporarily unavailable.")
        cid = await self.client_id()
        client = await self._http()
        try:
            response = await client.get(url, params={"client_id": cid})
        except httpx.TimeoutException as exc:
            raise UpstreamTimeout("The catalogue took too long to answer.") from exc
        except httpx.HTTPError as exc:
            raise UpstreamError("The catalogue is temporarily unavailable.") from exc
        if response.status_code in (401, 403):
            await self.client_id(force=True)
            raise UpstreamError("The catalogue is temporarily unavailable.")
        if response.status_code == 404:
            raise NotFound("That media resource does not exist.")
        if response.status_code >= 400:
            raise UpstreamError("The catalogue is temporarily unavailable.")
        try:
            return response.json()
        except ValueError as exc:
            raise UpstreamError("The catalogue is temporarily unavailable.") from exc

    async def resolve_stream(self, track_id: str) -> dict[str, Any]:
        """Resolve the playable HLS manifest, fast path first.

        Returns ``{hls_url, http_headers, ext, abr, is_live, duration_ms, drm}``.
        """
        fast = await self._resolve_via_api(track_id)
        if fast is not None:
            return fast
        return await self._resolve_with_extractor(track_id)

    async def _resolve_with_extractor(self, track_id: str) -> dict[str, Any]:
        """Fallback: the extractor library (slower, but tracks upstream changes)."""
        loop = asyncio.get_running_loop()

        def _blocking() -> dict[str, Any]:
            opts = {
                "quiet": True,
                "no_warnings": True,
                "skip_download": True,
                "socket_timeout": 20,
                "noprogress": True,
                "logger": _SILENT,
            }
            url = endpoint("DISCOVERY_TRACK_URL").replace("{id}", str(track_id))
            with extractor().YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=False)
            formats = info.get("formats") or []
            best = None
            for fmt in formats:
                protocol = (fmt.get("protocol") or "").lower()
                if "m3u8" not in protocol and "http" not in protocol:
                    continue
                if fmt.get("vcodec") not in (None, "none"):
                    continue
                if best is None or _int(fmt.get("abr")) > _int(best.get("abr")):
                    best = fmt
            if not best:
                raise DiscoveryError("No playable audio rendition was returned.")
            return {
                "hls_url": best.get("url"),
                "http_headers": best.get("http_headers") or {},
                "ext": best.get("ext") or "m4a",
                "abr": _int(best.get("abr")),
                "protocol": best.get("protocol"),
                "is_live": bool(info.get("is_live")),
                "duration_ms": _int((info.get("duration") or 0) * 1000),
                "drm": False,
            }

        try:
            return await loop.run_in_executor(None, _blocking)
        except Exception as exc:  # noqa: BLE001 - normalise the extractor's many error types
            message = str(exc)
            lowered = message.lower()
            if any(marker in lowered for marker in _DRM_MARKERS):
                raise DrmProtected() from exc
            if "404" in message or "not found" in lowered or "unavailable" in lowered:
                raise NotFound("This track is no longer available.") from exc
            if "geo" in lowered or "not available in your country" in lowered:
                raise UpstreamError("This track is not available in the server's region.") from exc
            log.warning("resolve failed", extra={"extra_fields": {"track_id": track_id, "error": safe_reason(exc)}})
            raise UpstreamError("This track could not be prepared for playback.") from exc

    # ------------------------------------------------------------------ misc
    async def waveform(self, track_id: str) -> dict[str, Any] | None:
        """Downsample the 1800-point waveform to ~100 points for the UI."""
        raw = await self.api_or_none(f"tracks/{track_id}")
        if not raw or not raw.get("waveform_url"):
            return None
        try:
            client = await self._http()
            response = await client.get(raw["waveform_url"])
            samples = response.json().get("samples") or []
        except (httpx.HTTPError, ValueError):
            return None
        if not samples:
            return None
        peak = max(samples) or 1
        step = max(1, len(samples) // 100)
        reduced = [round(max(samples[i : i + step]) / peak, 3) for i in range(0, len(samples), step)][:100]
        return {"peaks": reduced}


def _split_tags(tag_list: Any) -> list[str]:
    if not tag_list:
        return []
    if isinstance(tag_list, list):
        return [str(t).strip() for t in tag_list if str(t).strip()][:12]
    parts = re.split(r'["\s]+', str(tag_list))
    seen: list[str] = []
    for part in parts:
        part = part.strip()
        if part and part.lower() not in {p.lower() for p in seen}:
            seen.append(part)
    return seen[:12]


def encode_cursor(offset: int) -> str:
    """Opaque cursor for endpoints that paginate by a plain offset."""
    raw = json.dumps({"o": max(0, int(offset))}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _cursor_from_next(next_href: str | None, fallback_offset: int) -> str | None:
    """Turn the catalogue API's next_href into an opaque, client-safe cursor."""
    if not next_href:
        return None
    match = re.search(r"[?&]offset=(\d+)", next_href)
    offset = int(match.group(1)) if match else fallback_offset
    return encode_cursor(offset)


def decode_cursor(cursor: str | None) -> int:
    if not cursor:
        return 0
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded))
        return max(0, int(payload.get("o", 0)))
    except (ValueError, binascii.Error, json.JSONDecodeError):
        return 0


def validate_id(value: str) -> str:
    """SSRF guard: discovery ids are digits only."""
    if not re.fullmatch(r"\d{1,20}", value or ""):
        raise NotFound("Malformed track id.")
    return value


def validate_genre_slug(value: str) -> str:
    if not _GENRE_URN_SAFE.match(value or ""):
        raise NotFound("Unknown genre.")
    return value
