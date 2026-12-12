"""Configurable fakes for the catalogue tests: a primary source and a discovery client.

They record calls and can be told to fail, so a test can state "the primary source
is down" or "discovery answers slowly" in one line.
"""

from __future__ import annotations

import asyncio
import contextlib
import zlib
from typing import Any, AsyncIterator

from src.core.errors import NotFound, UpstreamError
from src.services.catalog.directory import DirTrack
from src.services.catalog.fetcher import SourceUnavailable
from src.services.catalog.parser import Row
from src.services.discovery import decode_cursor, encode_cursor


def row(artist: str, title: str, n: int, *, seconds: int = 200) -> Row:
    """A primary-source row with a stable song-page path."""
    slug = f"{artist}-{title}-{n}".replace(" ", "-")
    return Row(
        key=f"/song/{slug}/",
        title=title,
        artist=artist,
        mp3_url=f"https://media.example.test/f/{n}/{slug}.mp3",
        duration_s=seconds,
        page_path=f"/song/{slug}/",
        artist_path=f"/artist/{zlib.crc32(artist.encode()) % 9999}-{artist.lower().replace(' ', '-')}/",
    )


def dtrack(track_id: str, artist: str, title: str, *, artist_id: str | None = None, likes: int = 10, **extra: Any) -> dict[str, Any]:
    """A discovery track in the shape ``DiscoveryClient.track`` returns."""
    base: dict[str, Any] = {
        "id": track_id,
        "title": title,
        "artist": {
            "id": artist_id or str(zlib.crc32(artist.encode()) % 100000),
            "username": artist,
            "permalink": artist.lower().replace(" ", "-"),
            "avatar_url": f"https://img.example.test/avatars/{track_id}-large.jpg",
            "verified": False,
        },
        "artwork": {
            "small": f"https://img.example.test/a/{track_id}-t120x120.jpg",
            "medium": f"https://img.example.test/a/{track_id}-t300x300.jpg",
            "large": f"https://img.example.test/a/{track_id}-t500x500.jpg",
            "crop": f"https://img.example.test/a/{track_id}-crop.jpg",
        },
        "duration_ms": 200_000,
        "genre": "Electronic",
        "playable": True,
        "playback_count": 1000,
        "likes_count": likes,
        "reposts_count": 1,
        "comment_count": 0,
        "download_count": 0,
        "created_at": "2021-01-01T00:00:00Z",
        "display_date": None,
        "description": "",
        "tags": [],
        "permalink_url": f"https://catalogue.example.test/{track_id}",
        "license": None,
        "label": None,
        "isrc": None,
        "album": None,
        "waveform_url": f"https://wave.example.test/{track_id}.json",
        "user_favorite": False,
    }
    base.update(extra)
    return base


# One MPEG-1 layer III frame header + padding, repeated: enough to look like
# audio to the cache's early verdict without pulling in an encoder.
_FAKE_FRAME = b"\xff\xfb\x90\x00" + b"\x00" * 413
FAKE_MP3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + _FAKE_FRAME * 60  # ~25 KB


class _FakeAudio:
    """The slice of an httpx response the audio cache reads."""

    status_code = 200

    def __init__(self, body: bytes) -> None:
        self._body = body
        self.headers = {"content-type": "audio/mpeg", "content-length": str(len(body))}

    async def aiter_bytes(self, chunk: int = 65536) -> AsyncIterator[bytes]:
        for start in range(0, len(self._body), chunk):
            yield self._body[start : start + chunk]
            await asyncio.sleep(0)


class FakePrimary:
    """Stands in for ``PrimarySource``."""

    enabled = True
    # ``row()`` writes mp3_url on this host, and the catalogue only routes the
    # download through ``open_audio`` when the stored address is on the
    # primary's own origin — anything else goes to the network, which does not
    # exist for a fake. Without this, every primary track in the demo fails to
    # play (the browser suite caught it as the autoplay timeout).
    origin = "https://media.example.test"

    def __init__(self) -> None:
        self.rows: dict[str, list[Row]] = {}
        self.pages: dict[str, list[Row]] = {}
        self.error: Exception | None = None
        self.delay = 0.0
        self.searches: list[str] = []
        self.refreshed: str | None = None
        self.audio_error: Exception | None = None

    def set(self, query: str, rows: list[Row]) -> None:
        self.rows[query.casefold()] = rows

    async def search(self, query: str, *, fresh: bool = False) -> list[Row]:
        self.searches.append(query)
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return list(self.rows.get(" ".join(query.split()).casefold(), []))

    async def page(self, path: str, *, fresh: bool = False) -> list[Row]:
        if self.error is not None:
            raise self.error
        return list(self.pages.get(path, []))

    async def refresh_audio(self, track: DirTrack) -> str | None:
        return self.refreshed

    @contextlib.asynccontextmanager
    async def open_audio(self, url: str, start: int = 0) -> AsyncIterator[Any]:
        if self.audio_error is not None:
            raise self.audio_error
        yield _FakeAudio(FAKE_MP3)

    async def probe(self) -> tuple[str, float, str]:
        return ("down", 0.0, "fake") if self.error else ("ok", 1.0, "")

    def diagnostics(self) -> dict[str, object]:
        return {"enabled": True, "strategy": "structured", "breaker": "closed"}

    async def close(self) -> None:
        return None


class FakeDiscoveryClient:
    """Stands in for ``DiscoveryClient`` with canned, pageable data."""

    def __init__(self) -> None:
        self.search_data: dict[str, list[dict[str, Any]]] = {}
        self.related_data: dict[str, list[dict[str, Any]]] = {}
        self.artist_data: dict[str, list[dict[str, Any]]] = {}
        self.tracks: dict[str, dict[str, Any]] = {}
        self.chart: list[dict[str, Any]] = []
        self.playlists: dict[str, dict[str, Any]] = {}
        self.error: Exception | None = None
        self.calls: list[tuple[str, Any]] = []
        self.streams: dict[str, dict[str, Any]] = {}

    def _fail(self) -> None:
        if self.error is not None:
            raise self.error

    @staticmethod
    def _page(items: list[dict[str, Any]], limit: int, offset: int) -> tuple[list[dict[str, Any]], str | None]:
        page = items[offset : offset + limit]
        return page, (encode_cursor(offset + limit) if offset + limit < len(items) else None)

    async def search_tracks(self, query: str, *, limit: int = 30, offset: int = 0):
        self.calls.append(("search_tracks", (query, limit, offset)))
        self._fail()
        items = self.search_data.get(query.casefold(), [])
        page, cursor = self._page(items, limit, offset)
        return page, cursor, len(items)

    async def search_artists(self, query: str, *, limit: int = 30, offset: int = 0):
        self._fail()
        return [], None, 0

    async def search_playlists(self, query: str, *, limit: int = 30, offset: int = 0):
        self._fail()
        return [], None, 0

    async def get_track(self, track_id: str) -> dict[str, Any]:
        self.calls.append(("get_track", track_id))
        self._fail()
        if track_id not in self.tracks:
            raise NotFound("Track not found.")
        return self.tracks[track_id]

    async def get_tracks(self, ids: Any) -> list[dict[str, Any]]:
        self._fail()
        return [self.tracks[i] for i in ids if i in self.tracks]

    async def related(self, track_id: str, *, limit: int = 12, offset: int = 0):
        self.calls.append(("related", (track_id, limit, offset)))
        self._fail()
        return self._page(self.related_data.get(track_id, []), limit, offset)

    async def artist_tracks(self, artist_id: str, *, limit: int = 24, offset: int = 0):
        self._fail()
        return self._page(self.artist_data.get(artist_id, []), limit, offset)

    async def get_artist(self, artist_id: str) -> dict[str, Any]:
        self._fail()
        raise NotFound("Artist not found.")

    async def get_playlist(self, playlist_id: str) -> dict[str, Any]:
        self._fail()
        if playlist_id not in self.playlists:
            raise NotFound("Playlist not found.")
        return self.playlists[playlist_id]

    async def chart_trending(self, *, limit: int = 20, offset: int = 0):
        self.calls.append(("chart", (limit, offset)))
        self._fail()
        return self._page(self.chart, limit, offset)

    async def waveform(self, track_id: str):
        return {"peaks": [0.2, 0.4]}

    async def resolve_stream(self, track_id: str) -> dict[str, Any]:
        self._fail()
        if track_id in self.streams:
            return self.streams[track_id]
        return {
            "hls_url": "https://stream.example.test/playlist.m3u8",
            "http_headers": {"User-Agent": "test"},
            "duration_ms": 200_000,
        }

    async def client_id(self) -> str:
        return "key"

    def diagnostics(self) -> dict[str, Any]:
        return {"last_error": str(self.error)[:20] if self.error else None, "last_ok_age_s": 1.0}

    async def close(self) -> None:
        return None


class FakeAudioStore:
    """Stands in for ``AudioCache``: records which route a track took."""

    def __init__(self) -> None:
        self.direct: list[str] = []
        self.hls: list[tuple[str, str]] = []
        self.fail_direct: set[str] = set()
        self.entries: dict[str, Any] = {}

    async def ensure_direct(self, track_id: str, open_stream: Any, duration_ms: int = 0):
        self.direct.append(track_id)
        if track_id in self.fail_direct:
            raise UpstreamError("The audio source is not responding.")
        self.entries[track_id] = ("direct", duration_ms)
        return self.entries[track_id]

    async def ensure(self, track_id: str, hls_url: str, headers: dict[str, str], duration_ms: int = 0):
        self.hls.append((track_id, hls_url))
        self.entries[track_id] = ("hls", duration_ms)
        return self.entries[track_id]


class FakeAudio:
    """The few ``AudioCache`` members the routes touch, for tests that never stream."""

    def stat(self, track_id: str, quality: str = "low") -> None:
        return None

    peek = stat

    def is_cached(self, track_id: str, quality: str = "low") -> bool:
        return False

    def best_ready(self, track_id: str, wanted: str = "low") -> None:
        return None

    async def read_head(self, track_id: str, nbytes: int = 0, quality: str = "low") -> bytes:
        return b""

    def stats(self) -> dict[str, object]:
        return {"tracks_cached": 0, "tracks_transcoding": 0, "bytes_cached": 0, "max_bytes": 1, "disk_free": 10**12}

    async def ensure_direct(self, *args: Any, **kwargs: Any) -> Any:
        raise UpstreamError("not available in this test")

    async def shutdown(self) -> None:
        return None


class FakeLyricsService:
    async def get(self, track_id: str, **kwargs: Any) -> dict[str, Any]:
        return {"type": "none", "lines": [], "source": "none", "plain": None, "instrumental": False}

    async def close(self) -> None:
        return None


class FakeRecognizerService:
    """Returns a fixed identification (or a miss) and records the call."""

    def __init__(self) -> None:
        self.result: dict[str, Any] | None = {
            "title": "Sevgi",
            "artist": "Rayhon",
            "cover_url": None,
            "background_url": None,
            "key": "k1",
            "album": None,
            "released": None,
            "genre": "Pop",
        }
        self.calls = 0

    async def identify(self, payload: bytes, content_type: str) -> dict[str, Any]:
        self.calls += 1
        if self.result is None:
            return {"matched": False, "elapsed_ms": 5}
        return {"matched": True, "elapsed_ms": 5, "result": dict(self.result)}


__all__ = [
    "FakePrimary", "FakeDiscoveryClient", "FakeAudioStore", "FakeAudio", "FakeLyricsService",
    "FakeRecognizerService", "row", "dtrack",
    "SourceUnavailable", "decode_cursor",
]
