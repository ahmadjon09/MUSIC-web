"""Cover art, served from our own address.

Every track and artist image a client sees comes through ``/api/v1/art``. That
does three things at once:

* **Every track gets a picture.** The first source with an image wins: the address
  the catalogue gave us, then two public art-search endpoints (matched on artist
  and title), then the artist's picture, and finally a generated cover. The last
  step cannot fail, so no card is ever blank.
* **No third-party address reaches the browser.** Images are fetched here, checked
  and cached on disk; the client only ever sees ``/api/v1/art/...``.
* **The edge can cache it.** Real images are immutable (a year); a generated
  placeholder is cached briefly so a later successful lookup replaces it.

Safety: addresses are checked as public before any request, only JPEG/PNG/WebP/GIF
bytes are accepted (sniffed, not trusted from headers), and size is capped.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import hmac
import logging
import os
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx

from ..core.config import Settings, get_settings
from ..core.endpoints import endpoint
from ..core.netsafe import UnsafeUrl, assert_public_url
from .catalog.directory import TrackDirectory
from .catalog.fetcher import UA_PROFILES
from .catalog.text import match_score, similarity
from .discovery import artwork_variants
from .imgbb import ImageHost

log = logging.getLogger("auralis.art")

MAX_IMAGE_BYTES = 3 * 1024 * 1024
MISS_TTL = 30 * 60
SIZES = {"sm": 120, "md": 300, "lg": 600}
SIZE_NAMES = {"sm": "small", "md": "medium", "lg": "large"}
_COVER_KEYS = {"sm": "cover_small", "md": "cover_medium", "lg": "cover_big"}
_PICTURE_KEYS = {"sm": "picture_small", "md": "picture_medium", "lg": "picture_big"}

# Catalogue artwork ends in a size token we can swap for a CDN-resized variant.
_SIZED_ART = re.compile(r"-(?:large|t\d+x\d+|crop|tiny|small|badge|mini|original)\.jpg$")

CACHE_IMMUTABLE = "public, max-age=31536000, immutable"
CACHE_PLACEHOLDER = "public, max-age=900"


@dataclass(frozen=True)
class ArtResult:
    body: bytes
    content_type: str
    real: bool  # False for a generated placeholder
    #: The address of this picture on the image host, when it has been uploaded.
    hosted: str | None = None

    @property
    def cache_control(self) -> str:
        return CACHE_IMMUTABLE if self.real else CACHE_PLACEHOLDER

    @property
    def etag(self) -> str:
        return '"' + hashlib.blake2b(self.body, digest_size=10).hexdigest() + '"'


def sniff_image(data: bytes) -> str | None:
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None


_EXT = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}
_TYPE = {v: k for k, v in _EXT.items()}


# --------------------------------------------------------------------------- #
# signed remote images
# --------------------------------------------------------------------------- #
def sign_remote(url: str, secret: str) -> str:
    """A path that serves ``url`` through us. The signature stops the endpoint
    from being an open image proxy: only addresses this server issued work."""
    payload = base64.urlsafe_b64encode(url.encode()).rstrip(b"=").decode()
    sig = hmac.new((secret or "dev-secret").encode(), payload.encode(), "sha256").hexdigest()[:20]
    return f"/api/v1/art/u/{sig}/{payload}"


def open_remote(sig: str, payload: str, secret: str) -> str | None:
    expected = hmac.new((secret or "dev-secret").encode(), payload.encode(), "sha256").hexdigest()[:20]
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        return base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)).decode()
    except (ValueError, UnicodeDecodeError):
        return None


# --------------------------------------------------------------------------- #
# generated cover
# --------------------------------------------------------------------------- #
def initials(text: str) -> str:
    words = [w for w in "".join(ch if ch.isalnum() else " " for ch in text).split() if w]
    letters = "".join(w[0] for w in words[:2]).upper()
    return letters or "♪"


def placeholder_svg(seed_text: str, label: str = "") -> bytes:
    """A dark symmetric sound sculpture, stable for each recording."""
    digest = hashlib.sha256(seed_text.encode("utf-8")).digest()
    hue = 30 + digest[0] % 30
    heights = [18 + digest[1] % 18, 45 + digest[2] % 20, 70 + digest[3] % 24, 110]
    heights += heights[-2::-1]
    bars = "".join(f'<path d="M{96+i*18} {150-height/2}v{height}"/>' for i, height in enumerate(heights))
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300" width="300" height="300">'
        '<defs><radialGradient id="b"><stop stop-color="#282722"/><stop offset="1" stop-color="#0d1015"/></radialGradient>'
        f'<linearGradient id="a" x2="0" y2="1"><stop stop-color="hsl({hue} 64% 78%)"/>'
        f'<stop offset="1" stop-color="hsl({hue} 28% 42%)"/></linearGradient></defs>'
        '<rect width="300" height="300" fill="url(#b)"/>'
        '<g fill="none" stroke="#eed8a6"><circle cx="150" cy="150" r="109" opacity=".05"/>'
        '<circle cx="150" cy="150" r="87" opacity=".08"/><circle cx="150" cy="150" r="64" opacity=".12"/></g>'
        f'<g stroke="url(#a)" stroke-width="5" stroke-linecap="round">{bars}</g></svg>'
    )
    suffix = digest[:5].hex()
    svg = svg.replace('id="a"', f'id="a{suffix}"').replace('id="b"', f'id="b{suffix}"').replace("url(#a)", f"url(#a{suffix})").replace("url(#b)", f"url(#b{suffix})")
    return svg.encode("utf-8")


@lru_cache(maxsize=1)
def generated_cover() -> ArtResult:
    try:
        body = (Path(__file__).resolve().parents[2] / 'assets' / 'default-track.jpg').read_bytes()
        return ArtResult(body, "image/jpeg", False)
    except OSError:
        return ArtResult(placeholder_svg("default"), "image/svg+xml", False)


# --------------------------------------------------------------------------- #
# service
# --------------------------------------------------------------------------- #
class ArtworkService:
    def __init__(
        self,
        settings: Settings | None = None,
        directory: TrackDirectory | None = None,
        *,
        root: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        lookup_url: str | None = None,
        lookup_alt_url: str | None = None,
        guard: Any = assert_public_url,
        max_cache_bytes: int = 300 * 1024 * 1024,
        host: "ImageHost | None" = None,
        db: Any = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.directory = directory
        self.root = root or os.path.join(self.settings.data_dir or "/tmp/auralis", "art")
        os.makedirs(self.root, exist_ok=True)
        self.lookup_url = lookup_url if lookup_url is not None else endpoint("ART_LOOKUP_URL")
        self.lookup_alt_url = lookup_alt_url if lookup_alt_url is not None else endpoint("ART_LOOKUP_ALT_URL")
        self.max_cache_bytes = max_cache_bytes
        self.host = host
        #: Where the pictures are kept, so another server can answer them too.
        self.db = db
        self._guard = guard
        self._transport = transport
        self._client: httpx.AsyncClient | None = None
        self._gate = asyncio.Semaphore(6)
        self._inflight: dict[str, asyncio.Task[ArtResult]] = {}
        self._misses: dict[str, float] = {}
        self._hosted: dict[str, str] = {}
        self._host_failed: set[str] = set()
        self.fetched = 0
        self.lookups = 0
        self.fallbacks = 0
        self.last_ok_at: float | None = None

    # ------------------------------------------------------------------ http
    def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            hooks = {"request": [self._on_request]} if self._guard else {}
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(6.0, connect=4.0),
                follow_redirects=True,
                max_redirects=3,
                limits=httpx.Limits(max_connections=12, max_keepalive_connections=6),
                headers={"User-Agent": UA_PROFILES[0].ua, "Accept": "image/avif,image/webp,image/*,*/*;q=0.8"},
                transport=self._transport,
                event_hooks=hooks,  # type: ignore[arg-type]
            )
        return self._client

    async def _on_request(self, request: httpx.Request) -> None:
        await self._guard(str(request.url))

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()

    # ------------------------------------------------------------------ disk
    def _path(self, key: str, ext: str) -> str:
        return os.path.join(self.root, f"{key}.{ext}")

    def _read_cached(self, key: str) -> ArtResult | None:
        for ext in ("jpg", "png", "webp", "gif"):
            path = self._path(key, ext)
            try:
                with open(path, "rb") as handle:
                    body = handle.read()
                os.utime(path)
            except OSError:
                continue
            return ArtResult(body, _TYPE[ext], True)
        return None

    def _write_cached(self, key: str, result: ArtResult) -> None:
        ext = _EXT.get(result.content_type)
        if ext is None:
            return
        path = self._path(key, ext)
        tmp = f"{path}.{os.getpid()}.tmp"
        try:
            with open(tmp, "wb") as handle:
                handle.write(result.body)
            os.replace(tmp, path)
        except OSError:
            with contextlib.suppress(OSError):
                os.remove(tmp)

    def prune(self) -> int:
        """Drop the least recently used images beyond the size budget."""
        self._prune_stored()
        entries: list[tuple[float, int, str]] = []
        total = 0
        try:
            names = os.listdir(self.root)
        except OSError:
            return 0
        for name in names:
            path = os.path.join(self.root, name)
            try:
                info = os.stat(path)
            except OSError:
                continue
            if name.endswith(".tmp") and time.time() - info.st_mtime > 600:
                with contextlib.suppress(OSError):
                    os.remove(path)
                continue
            entries.append((info.st_mtime, info.st_size, path))
            total += info.st_size
        removed = 0
        if total > self.max_cache_bytes:
            for _mtime, size, path in sorted(entries):
                if total <= self.max_cache_bytes * 0.8:
                    break
                with contextlib.suppress(OSError):
                    os.remove(path)
                    total -= size
                    removed += 1
        return removed

    def _prune_stored(self, keep: int = 4000) -> None:
        """Keep the stored pictures to a number, oldest first.

        The pictures in the database are a copy of the ones on disk: without
        this they would grow for ever, and a picture that is asked for again
        is fetched again anyway.
        """
        if self.db is None:
            return

        def trim(conn: Any) -> None:
            conn.execute(
                "DELETE FROM artwork WHERE key NOT IN "
                "(SELECT key FROM artwork ORDER BY updated_at DESC LIMIT %s)",
                (keep,),
            )

        try:
            self.db.write_sync(trim)
        except Exception:  # noqa: BLE001 - a prune that fails is not a failure
            log.warning("the stored pictures could not be trimmed")

    # ------------------------------------------------------------------ fetching
    async def _download(self, url: str) -> ArtResult | None:
        """One image from one address, or None. Never raises."""
        try:
            async with self._gate:
                async with self._http().stream("GET", url) as response:
                    if response.status_code != 200:
                        return None
                    chunks: list[bytes] = []
                    size = 0
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > MAX_IMAGE_BYTES:
                            return None
                        chunks.append(chunk)
        except (httpx.HTTPError, UnsafeUrl, asyncio.TimeoutError, ValueError):
            return None
        body = b"".join(chunks)
        kind = sniff_image(body)
        if kind is None or len(body) < 200:
            return None
        self.fetched += 1
        self.last_ok_at = time.time()
        return ArtResult(body, kind, True)

    async def _json(self, url: str, params: dict[str, Any]) -> Any:
        try:
            async with self._gate:
                response = await self._http().get(url, params=params)
            if response.status_code != 200:
                return None
            return response.json()
        except (httpx.HTTPError, UnsafeUrl, asyncio.TimeoutError, ValueError):
            return None

    @staticmethod
    def _sized(url: str, size: str) -> str:
        """Pick the matching CDN variant when the address carries a size token."""
        if not _SIZED_ART.search(url):
            return url
        return artwork_variants(url).get(SIZE_NAMES[size], url)

    async def _lookup_track_url(self, artist: str, title: str, size: str) -> str | None:
        """A cover address for ``artist - title`` from the two public art endpoints."""
        self.lookups += 1
        query = f"{artist} {title}".strip()
        if not query:
            return None
        data = await self._json(self.lookup_url, {"q": query, "limit": 6})
        best: tuple[float, str] | None = None
        for item in (data or {}).get("data", []) if isinstance(data, dict) else []:
            album = item.get("album") or {}
            cover = album.get(_COVER_KEYS[size]) or album.get("cover_big") or album.get("cover_medium")
            if not cover:
                continue
            score = match_score(artist, title, str((item.get("artist") or {}).get("name") or ""), str(item.get("title") or ""))
            if best is None or score > best[0]:
                best = (score, cover)
        if best and best[0] >= 0.45:
            return best[1]
        data = await self._json(self.lookup_alt_url, {"term": query, "entity": "song", "limit": 6})
        for item in (data or {}).get("results", []) if isinstance(data, dict) else []:
            cover = item.get("artworkUrl100")
            if not cover:
                continue
            score = match_score(artist, title, str(item.get("artistName") or ""), str(item.get("trackName") or ""))
            if best is None or score > best[0]:
                best = (score, cover.replace("100x100bb", f"{SIZES[size]}x{SIZES[size]}bb"))
        return best[1] if best and best[0] >= 0.45 else None

    async def _lookup_artist_url(self, name: str, size: str) -> str | None:
        self.lookups += 1
        if not name:
            return None
        data = await self._json(f"{self.lookup_url.rstrip('/')}/artist", {"q": name, "limit": 5})
        for item in (data or {}).get("data", []) if isinstance(data, dict) else []:
            picture = item.get(_PICTURE_KEYS[size]) or item.get("picture_big")
            if picture and similarity(name, str(item.get("name") or "")) >= 0.6:
                return picture
        return None

    # ------------------------------------------------------------------ public
    async def track_art(self, track_id: str, size: str = "md") -> ArtResult:
        size = size if size in SIZES else "md"
        return await self._single_flight(f"t-{track_id}-{size}", lambda: self._resolve_track(track_id, size))

    async def artist_art(self, artist_id: str, size: str = "md") -> ArtResult:
        size = size if size in SIZES else "md"
        return await self._single_flight(f"a-{artist_id}-{size}", lambda: self._resolve_artist(artist_id, size))

    async def _single_flight(self, key: str, factory: Any) -> ArtResult:
        cached = await asyncio.to_thread(self._read_cached, key)
        if cached is not None:
            await self._store(key, cached)
            return await self._host(cached)
        task = self._inflight.get(key)
        if task is None or task.done():
            task = asyncio.create_task(factory())
            self._inflight[key] = task
        try:
            result = await asyncio.shield(task)
        finally:
            if task.done():
                self._inflight.pop(key, None)
        if result.real:
            await asyncio.to_thread(self._write_cached, key, result)
            await self._store(key, result)
            result = await self._host(result)
        return result

    async def _store(self, key: str, result: ArtResult) -> None:
        """Keep the picture in the database, so any server can answer it.

        The bytes and the digest of a picture travel together: the digest is
        how the hosted copy is found, and the bytes are how it is answered when
        it was never uploaded.
        """
        if self.db is None or not result.real or not result.body:
            return
        digest = hashlib.sha256(result.body).hexdigest()

        def write(conn: Any) -> None:
            conn.execute(
                "INSERT INTO artwork(key, content_type, digest, bytes, updated_at) VALUES (%s,%s,%s,%s,%s) "
                "ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, "
                "digest = excluded.digest, bytes = excluded.bytes, updated_at = excluded.updated_at",
                (key, result.content_type, digest, result.body, int(time.time())),
            )

        try:
            await self.db.write(write)
        except Exception:  # noqa: BLE001 - a picture that cannot be stored is still served
            log.warning("a picture could not be stored", extra={"extra_fields": {"key": key}})

    async def _host(self, result: ArtResult) -> ArtResult:
        """Put a picture on the image host, so it is served from there.

        The host is an addition, never a requirement: when there is no key, or
        the upload fails, the picture is served from here exactly as before. A
        picture that could not be uploaded is not tried again on every request.
        """
        if self.host is None or not self.host.enabled or not result.real:
            return result
        digest = hashlib.sha256(result.body).hexdigest()
        known = self._hosted.get(digest)
        if known:
            return ArtResult(result.body, result.content_type, result.real, known)
        if digest in self._host_failed:
            return result
        url = await self.host.hosted_url(result.body, result.content_type)
        if not url:
            self._host_failed.add(digest)
            return result
        self._hosted[digest] = url
        return ArtResult(result.body, result.content_type, result.real, url)

    def _missed(self, key: str) -> bool:
        stamp = self._misses.get(key)
        if stamp is None:
            return False
        if time.time() - stamp > MISS_TTL:
            self._misses.pop(key, None)
            return False
        return True

    def _miss(self, key: str) -> None:
        if len(self._misses) > 5000:
            self._misses.clear()
        self._misses[key] = time.time()

    async def _resolve_track(self, track_id: str, size: str) -> ArtResult:
        entry = await self.directory.track(track_id) if self.directory else None
        if entry is None:
            self.fallbacks += 1
            return generated_cover()
        miss_key = f"t-{track_id}"
        if entry.art_url:
            result = await self._download(self._sized(entry.art_url, size))
            if result is not None:
                return result
        if not self._missed(miss_key):
            found = await self._lookup_track_url(entry.artist, entry.title, size)
            if found:
                result = await self._download(found)
                if result is not None:
                    if self.directory is not None:
                        with contextlib.suppress(Exception):
                            await self.directory.set_track_art(track_id, found)
                    return result
            if entry.artist_id:
                artist = await self._resolve_artist(entry.artist_id, size, allow_placeholder=False)
                if artist is not None:
                    return artist
            self._miss(miss_key)
        self.fallbacks += 1
        return generated_cover()

    async def _resolve_artist(self, artist_id: str, size: str, *, allow_placeholder: bool = True) -> ArtResult | None:
        entry = await self.directory.artist(artist_id) if self.directory else None
        name = entry.name if entry else ""
        miss_key = f"a-{artist_id}"
        if entry and entry.art_url:
            result = await self._download(self._sized(entry.art_url, size))
            if result is not None:
                return result
        if entry and not self._missed(miss_key):
            found = await self._lookup_artist_url(name, size)
            if found:
                result = await self._download(found)
                if result is not None:
                    return result
            self._miss(miss_key)
        if not allow_placeholder:
            return None
        self.fallbacks += 1
        return generated_cover()

    async def remote_art(self, url: str, size: str = "md") -> ArtResult:
        size = size if size in SIZES else "md"
        # The key is a SHA-256 of the address and the size, so any server can
        # work out which stored picture answers for it.
        key = "r-" + hashlib.sha256(f"{url}|{size}".encode()).hexdigest()[:24]

        async def resolve() -> ArtResult:
            result = await self._download(self._sized(url, size))
            if result is not None:
                return result
            self.fallbacks += 1
            return generated_cover()

        return await self._single_flight(key, resolve)

    # ------------------------------------------------------------------ status
    def diagnostics(self) -> dict[str, object]:
        return {
            "fetched": self.fetched,
            "lookups": self.lookups,
            "placeholders": self.fallbacks,
            "last_ok_age_s": round(time.time() - self.last_ok_at, 1) if self.last_ok_at else None,
        }

