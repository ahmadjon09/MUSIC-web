"""The catalogue facade: the primary source and discovery behind one interface.

Routes, the recommender and recognition all talk to this class and never to a
source directly. It owns four things:

**Merge.** Search asks the primary source and the discovery catalogue at once.
Primary rows lead (they play with no transcoding); discovery tops the page up.
Duplicates collapse on a normalised artist+title key. A composite cursor remembers
where each source stopped, so deep paging is exact instead of approximate.

**Silent fallback.** Every source call is wrapped: a timeout, a block, a changed
page layout or a plain outage turns into "that source contributed nothing". The
chain is primary -> discovery -> last good cached answer -> an empty list with
HTTP 200. Callers never see a source error.

**Depth.** ``related`` builds a pool of up to a couple of hundred candidates from
every angle (discovery related pages, the track's own song page, its artist's
listing, searches on the artist), ranks them and pages through it.

**Audio.** ``ensure_audio`` turns a track id into bytes on disk: a direct download
for primary tracks (refreshing an expired address once), the HLS remux for
discovery tracks, and, if a primary track's file is gone for good, the same
recording from discovery.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections import Counter, deque
import base64
import dataclasses
import json
import logging
from typing import Any, Awaitable, Callable

import httpx

from ...core.cache import SwrCache
from ...core.config import Settings, get_settings
from ...core.errors import AppError, NotFound, UpstreamError
from ..artwork import sign_remote
from ..audio import AudioCache, AudioEntry
from ..discovery import DiscoveryClient, decode_cursor, encode_cursor
from .directory import DirTrack, TrackDirectory
from .genres import engagement_score, genre_by_slug, genre_slug_for
from .extended import query_variants
from .ids import is_primary_artist, is_primary_track, validate_artist_id
from .parser import Row
from .primary import PrimarySource
from .shape import (
    artist_art_path,
    from_directory,
    primary_track,
    publish_discovery,
    publish_discovery_artist,
    publish_playlist,
)
from .text import fold, match_score, norm_key, relevance, slugify

log = logging.getLogger("auralis.catalog")

#: How long search waits for the primary source before answering from discovery alone.
PRIMARY_BUDGET = 3.5
POOL_MAX = 240
#: A related list shorter than this is topped up (see ``Catalog._top_up``): "more like this"
#: must feel endless, and a track whose artist has six songs and no twin in the discovery
#: catalogue would otherwise offer six.
MIN_DEPTH = 60
_SOFT_ERRORS = (AppError, httpx.HTTPError, asyncio.TimeoutError)
_LEGACY_SKIP_PRIMARY = 10**6


# --------------------------------------------------------------------------- #
# cursors
# --------------------------------------------------------------------------- #
def encode_search_cursor(primary_offset: int, discovery_offset: int) -> str:
    raw = json.dumps({"p": primary_offset, "d": discovery_offset}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def decode_search_cursor(cursor: str | None) -> tuple[int, int]:
    """``(primary_offset, discovery_offset)``; a plain-offset cursor is discovery only."""
    if not cursor:
        return 0, 0
    try:
        payload = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (ValueError, json.JSONDecodeError):
        return 0, 0
    if not isinstance(payload, dict):
        return 0, 0
    try:
        if "p" in payload or "d" in payload:
            return max(0, int(payload.get("p", 0))), max(0, int(payload.get("d", 0)))
        return _LEGACY_SKIP_PRIMARY, max(0, int(payload.get("o", 0)))
    except (TypeError, ValueError):
        return 0, 0


def _track_key(track: dict[str, Any]) -> str:
    return norm_key(str((track.get("artist") or {}).get("username") or ""), str(track.get("title") or ""))


def merge_source_page(
    primary: list[dict[str, Any]],
    discovery: list[dict[str, Any]],
    limit: int,
    *,
    primary_keys: set[str] | None = None,
    query: str | None = None,
) -> tuple[list[dict[str, Any]], int, int]:
    """Interleave two already-ranked pages and report source rows consumed.

    Without ``query`` this keeps whichever source has rows left, primary first.
    With it, both pages are ranked together by how well each track answers the
    words that were typed (``text.relevance``), then by engagement, so an exact
    match found by the second source is not pushed below weaker matches from the
    first one. Order inside one score still follows the source's own ranking.
    """
    seen: set[str] = set()
    primary_keys = (primary_keys or set()) | {_track_key(track) for track in primary}

    def take_source_first() -> tuple[list[dict[str, Any]], int, int]:
        out: list[dict[str, Any]] = []
        p_used = d_used = 0
        while len(out) < limit and (p_used < len(primary) or d_used < len(discovery)):
            take_primary = p_used < len(primary)
            if take_primary:
                track = primary[p_used]
                p_used += 1
            else:
                track = discovery[d_used]
                d_used += 1
            key = _track_key(track)
            # Keep the local catalogue's canonical row when the discovery source has
            # another upload of the same recording (often with a bracketed suffix).
            if not take_primary and key in primary_keys:
                continue
            if key not in seen:
                seen.add(key)
                out.append(track)
        return out, p_used, d_used

    if not query or not (primary and discovery):
        return take_source_first()

    def score(index: int, track: dict[str, Any]) -> tuple[float, float, int]:
        artist = str((track.get("artist") or {}).get("username") or "")
        title = str(track.get("title") or "")
        # A later row is never worth more than an earlier one from the same source
        # unless the words fit it better: index breaks ties without reordering.
        return (round(relevance(query, artist, title), 3), round(engagement_score(track), 3), -index)

    pool: list[tuple[int, int, dict[str, Any]]] = [
        (0, index, track) for index, track in enumerate(primary)
    ]
    pool.extend((1, index, track) for index, track in enumerate(discovery))
    # Something that answers one of the words always outranks something that answers
    # none of them, so a loose hit is never padded above an exact one. Rows that match
    # nothing stay at the bottom instead of vanishing, which keeps a page full when a
    # source's results are sparse.
    pool.sort(
        key=lambda item: (
            score(item[1], item[2])[0] > 0,
            *score(item[1], item[2]),
            item[0] == 0,
        ),
        reverse=True,
    )

    out: list[dict[str, Any]] = []
    p_used = d_used = 0
    for source, index, track in pool:
        if len(out) >= limit:
            break
        p_used = max(p_used, index + 1) if source == 0 else p_used
        d_used = max(d_used, index + 1) if source == 1 else d_used
        key = _track_key(track)
        if source == 1 and key in primary_keys:
            continue
        if key in seen:
            continue
        seen.add(key)
        out.append(track)
    return out, p_used, d_used


def diversify(items: list[dict[str, Any]], max_run: int = 3) -> list[dict[str, Any]]:
    """Reorder (stably) so no artist appears more than ``max_run`` times in a row."""
    pending = list(items)
    out: list[dict[str, Any]] = []
    while pending:
        pick = 0
        if len(out) >= max_run:
            tail = {(t.get("artist") or {}).get("id") or (t.get("artist") or {}).get("username") for t in out[-max_run:]}
            if len(tail) == 1:
                banned = next(iter(tail))
                for index, candidate in enumerate(pending):
                    who = (candidate.get("artist") or {}).get("id") or (candidate.get("artist") or {}).get("username")
                    if who != banned:
                        pick = index
                        break
        out.append(pending.pop(pick))
    return out


def _common_genres(tracks: list[dict[str, Any]], count: int = 2) -> list[str]:
    """The genre labels most often seen on these tracks (primary rows carry none)."""
    seen = Counter(str(t["genre"]) for t in tracks if t.get("genre"))
    return [genre for genre, _n in seen.most_common(count)]


def blend(ranked: list[dict[str, Any]], share: float = 0.3) -> list[dict[str, Any]]:
    """Keep both sources visible in a ranked list.

    Within one source the order is untouched; across sources the natural (ranked)
    order wins, except that the primary source is pulled forward whenever it has
    fallen below ``share`` of the list so far. Without this a source that publishes
    no play or like counts sinks under one that does, and the merged list would
    quietly be single-source for its first dozens of rows. With only one source
    present the list is returned as it was.
    """
    flags = [is_primary_track(str(t.get("id") or "")) for t in ranked]
    count = sum(flags)
    if count == 0 or count == len(ranked):
        return ranked
    primary = deque(t for t, f in zip(ranked, flags) if f)
    other = deque(t for t, f in zip(ranked, flags) if not f)
    position = {id(t): i for i, t in enumerate(ranked)}
    out: list[dict[str, Any]] = []
    took = 0
    while primary or other:
        quota = int(share * (len(out) + 1))
        if primary and (not other or took < quota or position[id(primary[0])] < position[id(other[0])]):
            out.append(primary.popleft())
            took += 1
        else:
            out.append(other.popleft())
    return out


class Catalog:
    def __init__(
        self,
        settings: Settings | None = None,
        *,
        discovery: DiscoveryClient,
        primary: PrimarySource | None,
        directory: TrackDirectory,
        sign: Callable[[str], str] | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.discovery = discovery
        self.extended: Any = None
        self.uz: Any = None
        self.primary = primary
        self.directory = directory
        #: Wired by the service factory: the audio cache whose finished files are
        #: the authority for a duration the catalogue never learned.
        self.audio: Any = None
        self._sign = sign or (lambda url: sign_remote(url, self.settings.session_secret))
        self._caches: dict[str, SwrCache] = {}
        self._bridge = SwrCache(1800, stale=1800, max_items=3000)
        self._media_http: httpx.AsyncClient | None = None
        self.last_primary_status: str = "disabled" if (primary is None or not primary.enabled) else "idle"
        self.last_discovery_status: str = "idle"
        self._last_primary_warn: float = 0.0
        self._last_discovery_warn: float = 0.0

    def _note_primary_failure(self, code: str) -> None:
        import time as _time

        self.last_primary_status = code
        now = _time.monotonic()
        if now - self._last_primary_warn > 30.0:
            self._last_primary_warn = now
            log.warning(
                "primary catalogue unavailable; falling back to secondary catalogue",
                extra={"extra_fields": {"reason": code}},
            )

    def _note_discovery_failure(self, op: str, exc: Exception) -> None:
        import time as _time

        code = getattr(exc, "code", None) or type(exc).__name__.lower()
        self.last_discovery_status = str(code)
        now = _time.monotonic()
        if now - self._last_discovery_warn > 30.0:
            self._last_discovery_warn = now
            log.warning(
                "secondary catalogue request failed",
                extra={"extra_fields": {"op": op, "reason": str(code)}},
            )

    def source_header(self) -> str:
        """Compact neutral source-state token for ``X-Auralis-Source``."""
        primary_state = "disabled" if (self.primary is None or not self.primary.enabled) else self.last_primary_status
        return f"primary={primary_state};discovery={self.last_discovery_status}"

    def _get_media_http(self) -> httpx.AsyncClient:
        if self._media_http is None or self._media_http.is_closed:
            self._media_http = httpx.AsyncClient(
                timeout=httpx.Timeout(20.0, connect=8.0),
                follow_redirects=True,
                limits=httpx.Limits(max_connections=128, max_keepalive_connections=32),
            )
        return self._media_http

    async def close(self) -> None:
        await self.directory.flush()
        if self._media_http is not None and not self._media_http.is_closed:
            await self._media_http.aclose()

    # ------------------------------------------------------------------ caching
    def _cache(self, name: str, ttl: float, keep: float = 6 * 3600) -> SwrCache:
        cache = self._caches.get(name)
        if cache is None:
            cache = self._caches[name] = SwrCache(ttl, stale=max(ttl, 300.0), keep_on_error=keep, max_items=2500)
        return cache

    async def cached(self, name: str, key: str, ttl: float, factory: Callable[[], Awaitable[Any]], keep: float = 6 * 3600) -> Any:
        return await self._cache(name, ttl, keep).through(key, factory)

    # ------------------------------------------------------------------ source wrappers
    async def _primary_rows(self, query: str, *, budget: float | None = None) -> list[Row]:
        async def extra() -> list[Row]:
            if self.extended is None:
                return []
            task = asyncio.create_task(self.extended.search(query))
            try:
                return await asyncio.wait_for(asyncio.shield(task), min(budget or 1.5, 1.5))
            except asyncio.TimeoutError:
                task.add_done_callback(lambda t: t.cancelled() or t.exception())
                return []
            except Exception:
                return []

        async def uz() -> list[Row]:
            if self.uz is None:
                return []
            task = asyncio.create_task(self.uz.search(query))
            try:
                return await asyncio.wait_for(asyncio.shield(task), min(budget or 6.0, 6.0))
            except asyncio.TimeoutError:
                task.add_done_callback(lambda t: t.cancelled() or t.exception())
                return []
            except Exception:
                return []

        primary, extended_rows, uz_rows = await asyncio.gather(self._primary_only_rows(query, budget=budget), extra(), uz())
        merged: list[Row] = list(primary)
        keys = {norm_key(row.artist, row.title) for row in merged}
        for row in [*uz_rows, *extended_rows]:
            k = norm_key(row.artist, row.title)
            if k in keys:
                continue
            keys.add(k)
            merged.append(row)
        return merged

    async def _primary_only_rows(self, query: str, *, budget: float | None = None) -> list[Row]:
        if self.primary is None or not self.primary.enabled or not query.strip():
            if self.primary is None or not self.primary.enabled:
                self.last_primary_status = "disabled"
            return []
        async def variants():
            result = await self.primary.search(query)
            if result:
                return result
            for variant in query_variants(query):
                if variant.casefold() == query.casefold():
                    continue
                result = await self.primary.search(variant)
                if result:
                    return result
            return []
        task = asyncio.ensure_future(variants())
        try:
            rows = await asyncio.wait_for(asyncio.shield(task), budget) if budget else await task
            self.last_primary_status = "ok" if rows else "empty"
            return rows
        except asyncio.TimeoutError:
            task.add_done_callback(lambda t: t.cancelled() or t.exception())  # keep filling the cache quietly
            self._note_primary_failure("timeout")
            return []
        except _SOFT_ERRORS as exc:
            code = getattr(exc, "code", None) or type(exc).__name__.lower()
            self._note_primary_failure(str(code))
            return []

    async def _primary_page(self, path: str | None, *, budget: float | None = None) -> list[Row]:
        if self.primary is None or not self.primary.enabled or not path:
            if self.primary is None or not self.primary.enabled:
                self.last_primary_status = "disabled"
            return []
        task = asyncio.ensure_future(self.primary.page(path))
        try:
            rows = await asyncio.wait_for(asyncio.shield(task), budget) if budget else await task
            if rows:
                self.last_primary_status = "ok"
            return rows
        except asyncio.TimeoutError:
            task.add_done_callback(lambda t: t.cancelled() or t.exception())
            self._note_primary_failure("timeout")
            return []
        except _SOFT_ERRORS as exc:
            code = getattr(exc, "code", None) or type(exc).__name__.lower()
            self._note_primary_failure(str(code))
            return []

    async def _discovery_search(self, query: str, limit: int, offset: int) -> tuple[list[dict[str, Any]], str | None, int]:
        try:
            items, cursor, total = await self.discovery.search_tracks(query, limit=limit, offset=offset)
            self.last_discovery_status = "ok" if items else "empty"
            return items, cursor, total
        except _SOFT_ERRORS as exc:
            self._note_discovery_failure("search_tracks", exc)
            return [], None, 0

    # ------------------------------------------------------------------ publishing
    async def _known_duration(self, track_id: str) -> int:
        """A duration already learned for this track: the directory, then the cached file.

        Listings do not always print a length. Rather than publishing 0:00, a track
        keeps whatever was measured for it before — from its own audio bytes once
        that file exists, from an earlier parse otherwise.
        """
        entry = self.directory.peek_track(track_id)
        if entry is not None and entry.duration_ms > 0:
            return entry.duration_ms
        measurer = getattr(self.audio, "measured_duration", None)
        if callable(measurer):
            measured = await measurer(track_id)
            if measured > 0:
                await self.directory.set_track_duration(track_id, measured)
                return measured
        return 0

    @staticmethod
    def _apply_duration(payload: dict[str, Any], entry: DirTrack, duration_ms: int, max_duration_ms: int) -> None:
        payload["duration_ms"] = duration_ms
        entry.duration_ms = duration_ms
        payload["playable"] = not (max_duration_ms and duration_ms > max_duration_ms)

    async def publish_rows(self, rows: list[Row]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        entries: list[DirTrack] = []
        artists = []
        for row in rows:
            payload, entry, artist_entry = primary_track(row, self.settings.max_track_duration_ms)
            if payload["duration_ms"] <= 0:
                known = await self._known_duration(payload["id"])
                if known:
                    self._apply_duration(payload, entry, known, self.settings.max_track_duration_ms)
            if not payload["playable"]:
                continue
            out.append(payload)
            entries.append(entry)
            if artist_entry is not None:
                artists.append(artist_entry)
        await self.directory.put(entries, artists)
        return out

    async def publish_discovery_tracks(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        entries: list[DirTrack] = []
        artists = []
        for item in items:
            if not item.get("id") or not item.get("playable", True):
                continue
            payload, entry, artist_entry = publish_discovery(item)
            if payload["duration_ms"] <= 0:
                known = await self._known_duration(str(payload["id"]))
                if known:
                    self._apply_duration(payload, entry, known, self.settings.max_track_duration_ms)
            out.append(payload)
            entries.append(entry)
            if artist_entry is not None:
                artists.append(artist_entry)
        await self.directory.put(entries, artists)
        return out

    # ------------------------------------------------------------------ search
    async def search_tracks(
        self, query: str, *, limit: int = 24, cursor: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None, int]:
        """Blend primary and discovery rows on every page with one composite cursor."""
        query = " ".join(query.split())
        p_off, d_off = decode_search_cursor(cursor)

        async def run() -> tuple[list[dict[str, Any]], str | None, int]:
            discovery_task = asyncio.ensure_future(self._discovery_search(query, limit, d_off))
            extra_task = asyncio.create_task(self.extended.search(query)) if self.extended is not None else None
            use_uz_fallback = self.primary is None or not self.primary.enabled
            uz_task = asyncio.create_task(self.uz.search(query)) if self.uz is not None and use_uz_fallback else None
            rows = await self._primary_only_rows(query, budget=PRIMARY_BUDGET)
            d_items, d_next, d_total = await discovery_task

            # Consult slower fallback lists only if the two fast paths cannot fill a page.
            for task, timeout_s in ((uz_task, 3.5), (extra_task, 1.5)):
                if task is None:
                    continue
                if len(rows) + len(d_items) >= limit:
                    if not task.done():
                        task.add_done_callback(lambda t: t.cancelled() or t.exception())
                    continue
                try:
                    extras = await asyncio.wait_for(asyncio.shield(task), timeout_s)
                except Exception:
                    extras = []
                if not task.done():
                    task.add_done_callback(lambda t: t.cancelled() or t.exception())
                existing = {norm_key(row.artist, row.title) for row in rows}
                for row in extras:
                    key = norm_key(row.artist, row.title)
                    if key not in existing:
                        rows.append(row)
                        existing.add(key)

            # Filtering long mixes here keeps the source offset aligned with the
            # published primary page below.
            rows = [
                row for row in rows
                if not self.settings.max_track_duration_ms
                or not row.duration_s
                or row.duration_s * 1000 <= self.settings.max_track_duration_ms
            ]
            primary_page = await self.publish_rows(rows[p_off : p_off + limit])
            discovery_page = await self.publish_discovery_tracks(d_items)
            # Put discovery first and reserve roughly one third of each page for
            # the regional listing without hiding the wider catalogue beneath it.
            out, p_used, d_used = merge_source_page(
                primary_page,
                discovery_page,
                limit,
                primary_keys={norm_key(row.artist, row.title) for row in rows},
                query=query,
            )

            p_new = p_off + p_used
            if d_used < len(d_items):
                d_new = d_off + d_used
            elif d_next is not None:
                d_new = decode_cursor(d_next)
            else:
                d_new = d_off + d_used
            more_primary = p_new < len(rows)
            more_discovery = d_next is not None or d_used < len(d_items)
            next_cursor = encode_search_cursor(p_new, d_new) if (more_primary or more_discovery) else None
            return out, next_cursor, len(rows) + d_total

        return await self.cached("search", f"{query.casefold()}|{limit}|{p_off}|{d_off}", self.settings.search_cache_ttl_seconds, run)

    async def search_artists(self, query: str, *, limit: int = 24, cursor: str | None = None) -> tuple[list[dict[str, Any]], str | None, int]:
        offset = decode_cursor(cursor)

        async def run() -> tuple[list[dict[str, Any]], str | None, int]:
            try:
                items, next_cursor, total = await self.discovery.search_artists(query, limit=limit, offset=offset)
            except _SOFT_ERRORS:
                items, next_cursor, total = [], None, 0
            published = [publish_discovery_artist(i) for i in items]
            extra: list[dict[str, Any]] = []
            if offset == 0:
                extra = await self._primary_artists(query, {a["username"].casefold() for a in published})
            return published + extra, next_cursor, total + len(extra)

        return await self.cached("search_artists", f"{query.casefold()}|{limit}|{offset}", self.settings.search_cache_ttl_seconds, run)

    async def _primary_artists(self, query: str, have: set[str]) -> list[dict[str, Any]]:
        """Artists seen in the primary listing for ``query`` (name-matched, distinct)."""
        rows = await self._primary_rows(query, budget=PRIMARY_BUDGET)
        found: dict[str, dict[str, Any]] = {}
        entries = []
        for row in rows:
            if not row.artist or row.artist.casefold() in have:
                continue
            _payload, track_entry, artist_entry = primary_track(row)
            artist_id = track_entry.artist_id
            if not artist_id or artist_entry is None:
                continue
            slot = found.setdefault(artist_id, {
                "id": artist_id, "username": row.artist, "permalink": slugify(row.artist),
                "avatar_url": artist_art_path(artist_id), "banner_url": None, "bio": "",
                "followers_count": 0, "followings_count": 0, "track_count": 0, "playlist_count": 0,
                "likes_count": 0, "reposts_count": 0, "verified": False, "city": None,
                "country_code": None, "created_at": None, "permalink_url": "",
            })
            slot["track_count"] += 1
            entries.append(artist_entry)
        await self.directory.put((), entries)
        return sorted(found.values(), key=lambda a: a["track_count"], reverse=True)[:6]

    async def search_playlists(self, query: str, *, limit: int = 24, cursor: str | None = None) -> tuple[list[dict[str, Any]], str | None, int]:
        offset = decode_cursor(cursor)

        async def run() -> tuple[list[dict[str, Any]], str | None, int]:
            try:
                items, next_cursor, total = await self.discovery.search_playlists(query, limit=limit, offset=offset)
            except _SOFT_ERRORS:
                return [], None, 0
            return [publish_playlist(i, self._sign) for i in items], next_cursor, total

        return await self.cached("search_playlists", f"{query.casefold()}|{limit}|{offset}", self.settings.search_cache_ttl_seconds, run)

    async def suggest(self, query: str) -> dict[str, list[dict[str, Any]]]:
        async def run() -> dict[str, list[dict[str, Any]]]:
            (tracks, _c, _t), (artists, _c2, _t2) = await asyncio.gather(
                self.search_tracks(query, limit=6), self.search_artists(query, limit=3)
            )
            return {"tracks": tracks[:6], "artists": artists[:3]}

        return await self.cached("suggest", query.casefold(), self.settings.search_cache_ttl_seconds, run)

    # ------------------------------------------------------------------ tracks
    async def get_track(self, track_id: str) -> dict[str, Any]:
        if is_primary_track(track_id):
            entry = await self.directory.track(track_id)
            if entry is None:
                raise NotFound("Track not found.")
            if (
                (entry.artist.strip().casefold() in {"", "unknown artist", "unknown"} or entry.duration_ms == 0)
                and entry.ref.get("page")
                and self.primary is not None
                and self.primary.enabled
            ):
                rows = await self._primary_page(entry.ref.get("page"), budget=1.5)
                if rows:
                    await self.publish_rows(rows)
                    refreshed = await self.directory.track(track_id)
                    if refreshed is not None:
                        entry = refreshed
            if entry.duration_ms <= 0:
                # The page never printed a length: take the one measured from the audio.
                known = await self._known_duration(track_id)
                if known:
                    entry.duration_ms = known
            return from_directory(entry, self.settings.max_track_duration_ms)

        async def run() -> dict[str, Any]:
            raw = await self.discovery.get_track(track_id)
            payload, entry, artist_entry = publish_discovery(raw)
            await self.directory.put([entry], [artist_entry] if artist_entry else [])
            if payload.get("duration_ms", 0) <= 0:
                known = await self._known_duration(track_id)
                if known:
                    payload["duration_ms"] = known
                    entry.duration_ms = known
            return payload

        return await self.cached("track", track_id, self.settings.track_cache_ttl_seconds, run, keep=24 * 3600)

    async def get_tracks(self, ids: list[str]) -> list[dict[str, Any]]:
        """Bulk lookup for libraries: directory first, discovery for numeric strays."""
        known = await self.directory.tracks(ids)
        out: dict[str, dict[str, Any]] = {
            i: from_directory(e, self.settings.max_track_duration_ms) for i, e in known.items()
        }
        stray = [i for i in ids if i not in out and not is_primary_track(i)]
        if stray:
            try:
                fetched = await self.discovery.get_tracks(stray)
            except _SOFT_ERRORS:
                fetched = []
            for track in await self.publish_discovery_tracks(fetched):
                out[track["id"]] = track
        # A library row whose duration was never printed still knows its length
        # once the file has been played: one cheap lookup per unknown id.
        for track_id, payload in out.items():
            if int(payload.get("duration_ms") or 0) > 0:
                continue
            measured = await self._known_duration(track_id)
            if measured:
                payload["duration_ms"] = measured
                payload["playable"] = not (
                    self.settings.max_track_duration_ms and measured > self.settings.max_track_duration_ms
                )
        return [out[i] for i in ids if i in out]

    # ------------------------------------------------------------------ related
    async def related(self, track_id: str, *, limit: int = 24, cursor: str | None = None) -> tuple[list[dict[str, Any]], str | None]:
        offset = decode_cursor(cursor)
        pool = await self._related_pool(track_id)
        page = pool[offset : offset + limit]
        more = offset + limit < len(pool)
        return page, (encode_cursor(offset + limit) if more else None)

    async def _related_pool(self, track_id: str) -> list[dict[str, Any]]:
        async def run() -> list[dict[str, Any]]:
            return await self._build_pool(track_id)

        return await self.cached("related", track_id, self.settings.related_cache_ttl_seconds, run, keep=12 * 3600)

    async def related_light(self, track_id: str, *, limit: int = 30) -> list[dict[str, Any]]:
        """A cheap related list (one request per source) for callers that fan out over
        many seeds, such as recommendations. ``related`` is the deep version."""

        async def run() -> list[dict[str, Any]]:
            entry = await self.directory.track(track_id) if is_primary_track(track_id) else None
            if entry is None and is_primary_track(track_id):
                return []
            discovery_id = track_id
            out: list[dict[str, Any]] = []
            if entry is not None:
                out.extend(await self._primary_rows_published(entry.ref.get("page")))
                bridged = await self.bridge(entry)
                if bridged is None:
                    return out[:limit]
                discovery_id = str(bridged["id"])
            try:
                items, _cursor = await self.discovery.related(discovery_id, limit=min(limit, 50))
            except _SOFT_ERRORS:
                items = []
            out.extend(await self.publish_discovery_tracks(items))
            return [t for t in out if t.get("id") != track_id][:limit]

        return await self.cached("related_light", f"{track_id}|{limit}", self.settings.related_cache_ttl_seconds, run, keep=12 * 3600)

    async def bridge(self, entry: DirTrack) -> dict[str, Any] | None:
        """The discovery catalogue's version of a primary-source track, if there is one."""

        async def run() -> dict[str, Any] | None:
            query = f"{entry.artist} {entry.title}".strip()
            items, _c, _t = await self._discovery_search(query, 8, 0)
            best: tuple[float, dict[str, Any]] | None = None
            for item in items:
                if not item.get("playable", True):
                    continue
                artist = str((item.get("artist") or {}).get("username") or "")
                score = match_score(entry.artist, entry.title, artist, str(item.get("title") or ""))
                if entry.duration_ms and item.get("duration_ms"):
                    gap = abs(entry.duration_ms - int(item["duration_ms"]))
                    if gap > max(25_000, entry.duration_ms * 0.2):
                        continue
                if best is None or score > best[0]:
                    best = (score, item)
            return best[1] if best and best[0] >= 0.6 else None

        return await self._bridge.through(f"b:{entry.id}", run)

    async def _build_pool(self, track_id: str) -> list[dict[str, Any]]:
        entry = await self.directory.track(track_id)
        try:
            base = await self.get_track(track_id)
        except _SOFT_ERRORS:
            # The seed was listed moments ago (that is how a caller has its id), so the
            # directory still knows its artist and title even if a refresh fails now.
            if entry is None:
                raise
            base = from_directory(entry, self.settings.max_track_duration_ms)
        artist = base.get("artist") or {}
        artist_name = str(artist.get("username") or "")
        title = str(base.get("title") or "")
        own_key = norm_key(artist_name, title)

        discovery_id: str | None = None
        if not is_primary_track(track_id):
            discovery_id = track_id
        elif entry is not None:
            bridged = await self.bridge(entry)
            discovery_id = str(bridged["id"]) if bridged else None

        sources: list[tuple[str, float, Awaitable[Any]]] = []
        if discovery_id:
            sources.append(("related", 3.0, self._discovery_related_pages(discovery_id)))
        artist_numeric = str(artist.get("id") or "")
        if artist_numeric.isdigit():
            sources.append(("artist", 2.0, self._discovery_artist(artist_numeric)))
        if entry is not None and is_primary_track(track_id):
            sources.append(("song_page", 2.6, self._primary_rows_published(entry.ref.get("page"))))
            sources.append(("artist_page", 2.2, self._primary_rows_published(entry.ref.get("artist_page"))))
        if artist_name:
            sources.append(("search", 1.4, self._primary_search_published(artist_name)))
            sources.append(("discovery_search", 1.0, self._discovery_search_published(artist_name)))
        if title and len(title.split()) <= 4:
            sources.append(("title_search", 0.8, self._primary_search_published(title)))

        results = await asyncio.gather(*(s[2] for s in sources), return_exceptions=True)
        scored: dict[str, tuple[float, dict[str, Any]]] = {}
        for (name, weight, _coro), result in zip(sources, results):
            if isinstance(result, BaseException):
                continue
            total = max(1, len(result))
            for index, item in enumerate(result):
                if item.get("id") == track_id or not item.get("playable", True):
                    continue
                key = _track_key(item)
                if key == own_key:
                    continue
                relevance = weight * (1.0 - 0.6 * index / total)
                if str((item.get("artist") or {}).get("username") or "").casefold() == artist_name.casefold():
                    relevance += 0.9
                relevance += min(1.0, engagement_score(item) / 40.0)
                previous = scored.get(key)
                if previous is None or relevance > previous[0]:
                    scored[key] = (relevance, item)
        ranked = [item for _score, item in sorted(scored.values(), key=lambda pair: pair[0], reverse=True)]
        pool = diversify(blend(ranked)[:POOL_MAX])
        return await self._top_up(
            pool,
            exclude_ids={track_id},
            exclude_keys={own_key},
            genres=[base.get("genre"), *_common_genres(pool)],
        )

    async def _top_up(
        self,
        pool: list[dict[str, Any]],
        *,
        exclude_ids: set[str],
        exclude_keys: set[str],
        genres: list[str | None],
        target: int = MIN_DEPTH,
    ) -> list[dict[str, Any]]:
        """Pad a thin pool with the seed's genre pages, then the chart.

        What is real stays first and keeps its order; what is added is only ever appended,
        so a good list is not diluted and a thin one is not left to end after six tracks.
        Duplicates, the seed itself (``exclude_*``) and unplayable tracks are skipped, and
        every step fails softly: a source that is down just adds nothing. A pool that is
        already deep costs no extra upstream calls.
        """
        if len(pool) >= target:
            return pool
        out = list(pool)
        have_ids = {str(t["id"]) for t in out} | exclude_ids
        have_keys = {_track_key(t) for t in out} | exclude_keys

        def take(rows: list[dict[str, Any]]) -> None:
            for track in rows:
                key = _track_key(track)
                if str(track["id"]) in have_ids or key in have_keys or not track.get("playable", True):
                    continue
                out.append(track)
                have_ids.add(str(track["id"]))
                have_keys.add(key)

        slugs: list[str] = []
        for genre in genres:
            slug = genre_slug_for(genre)
            if slug and slug not in slugs:
                slugs.append(slug)
        for slug in slugs[:2]:
            cursor: str | None = None
            for _ in range(3):
                if len(out) >= target:
                    break
                try:
                    rows, cursor = await self.genre(slug, limit=30, cursor=cursor)
                except _SOFT_ERRORS:
                    break
                take(rows)
                if cursor is None:
                    break
        cursor = None
        for _ in range(4):
            if len(out) >= target:
                break
            try:
                rows, cursor = await self.chart(limit=30, cursor=cursor)
            except _SOFT_ERRORS:
                break
            take(rows)
            if cursor is None:
                break
        return diversify(out)[:POOL_MAX]

    async def _discovery_related_pages(self, discovery_id: str, pages: int = 3) -> list[dict[str, Any]]:
        async def one(offset: int) -> list[dict[str, Any]]:
            try:
                items, _cursor = await self.discovery.related(discovery_id, limit=50, offset=offset)
            except _SOFT_ERRORS:
                return []
            return items

        batches = await asyncio.gather(*(one(i * 50) for i in range(pages)))
        return await self.publish_discovery_tracks([item for batch in batches for item in batch])

    async def _discovery_artist(self, artist_id: str) -> list[dict[str, Any]]:
        try:
            items, _cursor = await self.discovery.artist_tracks(artist_id, limit=40)
        except _SOFT_ERRORS:
            return []
        return await self.publish_discovery_tracks(items)

    async def _discovery_search_published(self, query: str) -> list[dict[str, Any]]:
        items, _c, _t = await self._discovery_search(query, 40, 0)
        return await self.publish_discovery_tracks(items)

    async def _primary_search_published(self, query: str) -> list[dict[str, Any]]:
        return await self.publish_rows(await self._primary_rows(query, budget=PRIMARY_BUDGET))

    async def _primary_rows_published(self, path: str | None) -> list[dict[str, Any]]:
        return await self.publish_rows(await self._primary_page(path))

    # ------------------------------------------------------------------ artists
    async def get_artist(self, artist_id: str) -> dict[str, Any]:
        artist_id = validate_artist_id(artist_id)
        if is_primary_artist(artist_id):
            entry = await self.directory.artist(artist_id)
            if entry is None:
                raise NotFound("Artist not found.")
            artist_page = str(entry.ref.get("page") or "")
            rows = await self._primary_page(artist_page or None)
            if not rows:
                rows = await self._primary_rows(entry.name, budget=PRIMARY_BUDGET)
            mine = [r for r in rows if fold(r.artist) == fold(entry.name)]
            if not mine and artist_page.startswith("/artist/"):
                # A dedicated artist page may omit the performer label on each
                # card; its scope is unambiguous, unlike a free-text search.
                mine = rows
            return {
                "id": artist_id, "username": entry.name, "permalink": entry.permalink,
                "avatar_url": artist_art_path(artist_id), "banner_url": None, "bio": "",
                "followers_count": 0, "followings_count": 0, "track_count": len(mine), "playlist_count": 0,
                "likes_count": 0, "reposts_count": 0, "verified": False, "city": None,
                "country_code": None, "created_at": None, "permalink_url": "",
            }

        async def run() -> dict[str, Any]:
            return publish_discovery_artist(await self.discovery.get_artist(artist_id))

        return await self.cached("artist", artist_id, self.settings.track_cache_ttl_seconds, run, keep=24 * 3600)

    async def artist_tracks(self, artist_id: str, *, limit: int = 24, cursor: str | None = None) -> tuple[list[dict[str, Any]], str | None]:
        artist_id = validate_artist_id(artist_id)
        offset = decode_cursor(cursor)

        async def run() -> tuple[list[dict[str, Any]], str | None]:
            if is_primary_artist(artist_id):
                entry = await self.directory.artist(artist_id)
                if entry is None:
                    raise NotFound("Artist not found.")
                artist_page = str(entry.ref.get("page") or "")
                rows = await self._primary_page(artist_page or None)
                if not rows:
                    rows = await self._primary_rows(entry.name, budget=PRIMARY_BUDGET)
                mine = [r for r in rows if fold(r.artist) == fold(entry.name)]
                if not mine and artist_page.startswith("/artist/"):
                    mine = [dataclasses.replace(row, artist=entry.name, artist_path=artist_page) for row in rows]
                page = mine[offset : offset + limit]
                more = offset + limit < len(mine)
                return await self.publish_rows(page), (encode_cursor(offset + limit) if more else None)
            try:
                items, next_cursor = await self.discovery.artist_tracks(artist_id, limit=limit, offset=offset)
            except _SOFT_ERRORS:
                return [], None
            return await self.publish_discovery_tracks(items), next_cursor

        return await self.cached("artist_tracks", f"{artist_id}|{limit}|{offset}", self.settings.related_cache_ttl_seconds, run)

    # ------------------------------------------------------------------ playlists, charts, genres
    async def get_playlist(self, playlist_id: str) -> dict[str, Any]:
        async def run() -> dict[str, Any]:
            raw = await self.discovery.get_playlist(playlist_id)
            tracks = await self.publish_discovery_tracks(raw.get("tracks") or [])
            payload = publish_playlist(raw, self._sign)
            payload["tracks"] = tracks
            return payload

        return await self.cached("playlist", playlist_id, self.settings.track_cache_ttl_seconds, run, keep=24 * 3600)

    async def playlist_related(
        self, playlist_id: str, *, limit: int = 24, cursor: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None]:
        """Tracks that fit a playlist but are not in it: a deep, pageable list.

        Seeds are spread across the playlist (first, middle, last and a quarter
        in), so a playlist that drifts from one style to another gets suggestions
        for both ends instead of only the opening tracks. Each seed contributes its
        related list; the playlist's most frequent artists add their other tracks.
        """
        offset = decode_cursor(cursor)

        async def run() -> list[dict[str, Any]]:
            playlist = await self.get_playlist(playlist_id)
            members = playlist.get("tracks") or []
            if not members:
                return []
            member_ids = {str(t["id"]) for t in members}
            member_keys = {_track_key(t) for t in members}
            count = len(members)
            picks = sorted({0, count // 4, count // 2, (3 * count) // 4, count - 1})
            seeds = [str(members[i]["id"]) for i in picks if i < count][:5]
            artist_counts: dict[str, int] = {}
            for track in members:
                aid = str((track.get("artist") or {}).get("id") or "")
                if aid:
                    artist_counts[aid] = artist_counts.get(aid, 0) + 1
            top_artists = [a for a, _n in sorted(artist_counts.items(), key=lambda kv: kv[1], reverse=True)[:2]]

            jobs: list[tuple[float, Awaitable[Any]]] = [(1.0, self.related_light(seed, limit=40)) for seed in seeds]
            for aid in top_artists:
                jobs.append((0.8, self._artist_tracks_flat(aid)))
            results = await asyncio.gather(*(j[1] for j in jobs), return_exceptions=True)

            best: dict[str, tuple[float, dict[str, Any]]] = {}
            for (weight, _coro), result in zip(jobs, results):
                if isinstance(result, BaseException):
                    continue
                for index, track in enumerate(result):
                    key = _track_key(track)
                    if str(track.get("id")) in member_ids or key in member_keys or not track.get("playable", True):
                        continue
                    score = weight * 100 + engagement_score(track) - index * 0.2
                    # Appearing under several seeds is the strongest "fits the whole list" signal.
                    if key in best:
                        score = max(score, best[key][0]) + 25
                    if key not in best or score > best[key][0]:
                        best[key] = (score, track)
            ranked = [t for _s, t in sorted(best.values(), key=lambda pair: pair[0], reverse=True)]
            pool = diversify(blend(ranked)[:POOL_MAX])
            return await self._top_up(
                pool,
                exclude_ids=member_ids,
                exclude_keys=member_keys,
                genres=[playlist.get("genre"), *_common_genres(members)],
            )

        pool = await self.cached("playlist_related", playlist_id, self.settings.related_cache_ttl_seconds, run, keep=12 * 3600)
        page = pool[offset : offset + limit]
        return page, (encode_cursor(offset + limit) if offset + limit < len(pool) else None)

    async def _artist_tracks_flat(self, artist_id: str) -> list[dict[str, Any]]:
        items, _cursor = await self.artist_tracks(artist_id, limit=40)
        return items

    async def waveform(self, track_id: str) -> dict[str, Any]:
        if is_primary_track(track_id):
            return {"peaks": []}

        async def run() -> dict[str, Any]:
            return (await self.discovery.waveform(track_id)) or {"peaks": []}

        return await self.cached("waveform", track_id, 24 * 3600, run)

    async def chart(self, *, limit: int = 20, cursor: str | None = None) -> tuple[list[dict[str, Any]], str | None]:
        offset = decode_cursor(cursor)

        async def run() -> tuple[list[dict[str, Any]], str | None]:
            primary_task = (
                asyncio.ensure_future(self._primary_page("/", budget=PRIMARY_BUDGET))
                if offset == 0
                else None
            )
            try:
                items, next_cursor = await self.discovery.chart_trending(limit=limit, offset=offset)
                self.last_discovery_status = "ok" if items else "empty"
            except _SOFT_ERRORS as exc:
                self._note_discovery_failure("chart_trending", exc)
                items, next_cursor = [], None
            published = await self.publish_discovery_tracks(items)
            if primary_task is not None:
                home_rows = await primary_task
                if not home_rows and not published:
                    home_rows = await self._primary_rows("top hits", budget=PRIMARY_BUDGET)
                if home_rows:
                    primary_items = await self.publish_rows(home_rows[:limit])
                    if not published:
                        return primary_items[:limit], None
                    have = {_track_key(t) for t in primary_items}
                    merged = blend(primary_items + [t for t in published if _track_key(t) not in have], share=0.35)
                    return merged[:limit], next_cursor
            return published, next_cursor

        return await self.cached("charts", f"{limit}|{offset}", 300, run)

    async def genre(self, slug: str, *, limit: int = 24, cursor: str | None = None) -> tuple[list[dict[str, Any]], str | None]:
        genre = genre_by_slug(slug)
        if slug == "uzbek":
            p_off, d_off = decode_search_cursor(cursor)
            use_primary = p_off < _LEGACY_SKIP_PRIMARY
        else:
            p_off, d_off = 0, decode_cursor(cursor)
            use_primary = False

        async def run() -> tuple[list[dict[str, Any]], str | None]:
            page = min(limit, 50)
            primary_task = None
            if use_primary and self.primary is not None and self.primary.enabled:
                primary_task = asyncio.create_task(self._primary_genre(slug, genre["query"]))

            raw, d_next, _total = await self._discovery_search(genre["query"], page, d_off)
            playable = [t for t in raw if t.get("playable", True)]
            playable.sort(key=engagement_score, reverse=True)
            discovery_items = await self.publish_discovery_tracks(playable)
            primary_rows = await primary_task if primary_task is not None else []
            primary_rows = [
                row for row in primary_rows
                if not self.settings.max_track_duration_ms
                or not row.duration_s
                or row.duration_s * 1000 <= self.settings.max_track_duration_ms
            ]
            primary_items = await self.publish_rows(primary_rows[p_off : p_off + page])
            items, p_used, d_used = merge_source_page(
                primary_items,
                discovery_items,
                page,
                primary_keys={norm_key(row.artist, row.title) for row in primary_rows},
            )

            d_new = d_off + d_used
            if d_used >= len(raw) and d_next is not None:
                d_new = decode_cursor(d_next)
            more_discovery = d_next is not None or d_used < len(raw)
            if use_primary:
                p_new = p_off + p_used
                more_primary = p_new < len(primary_rows)
                next_cursor = encode_search_cursor(p_new, d_new) if more_primary or more_discovery else None
            else:
                next_cursor = encode_cursor(d_new) if more_discovery else None
            return items, next_cursor

        return await self.cached("genre", f"{slug}|{limit}|{p_off}|{d_off}", 600, run)

    async def _primary_genre(self, slug: str, fallback_query: str) -> list[Row]:
        if self.primary is None or not self.primary.enabled:
            return []
        genre_fn = getattr(self.primary, "genre_listing", None)
        if callable(genre_fn):
            try:
                rows = await asyncio.wait_for(asyncio.shield(asyncio.ensure_future(genre_fn(slug))), PRIMARY_BUDGET)
                if rows:
                    self.last_primary_status = "ok"
                    return rows
            except asyncio.TimeoutError:
                self._note_primary_failure("timeout")
            except _SOFT_ERRORS as exc:
                self._note_primary_failure(str(getattr(exc, "code", None) or type(exc).__name__.lower()))
        return await self._primary_rows(fallback_query, budget=PRIMARY_BUDGET)

    # ------------------------------------------------------------------ recognition
    async def recognition_matches(
        self, artist: str | None, title: str, *, genre: str | None = None, want: int = 5
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """The identified song plus at least ``want`` more relevant tracks.

        Queries widen until there are enough candidates: ``artist title`` first
        (other uploads of the song), then the title alone, then the artist alone
        (more of their music), then the best candidate's related pool. If sources
        are degraded and that still falls short, the song's genre page and finally
        the chart fill the list, so the screen is never left with a lone result.
        """
        artist = (artist or "").strip()
        title = title.strip()
        candidates: dict[str, tuple[float, dict[str, Any]]] = {}

        async def gather_for(query: str) -> None:
            if not query.strip():
                return
            (tracks, _c, _t) = await self.search_tracks(query, limit=20)
            for track in tracks:
                name = str((track.get("artist") or {}).get("username") or "")
                score = match_score(artist, title, name, str(track.get("title") or ""))
                if artist and name.casefold() == artist.casefold():
                    score = max(score, 0.3)  # same artist, different song: still relevant
                key = _track_key(track)
                if key not in candidates or score > candidates[key][0]:
                    candidates[key] = (score, track)

        for query in (f"{artist} {title}", title, artist):
            await gather_for(query)
            if len(candidates) >= want + 1:
                break

        def ordered() -> list[tuple[float, dict[str, Any]]]:
            def rank(pair: tuple[float, dict[str, Any]]) -> tuple[float, int, float]:
                score, track = pair
                is_primary = 1 if is_primary_track(str(track.get("id"))) else 0
                return (round(score, 2), is_primary, engagement_score(track))

            return sorted(candidates.values(), key=rank, reverse=True)

        ranked = ordered()
        if len(ranked) < want + 1 and ranked:
            seed = ranked[0][1]
            try:
                more, _next = await self.related(str(seed["id"]), limit=30)
            except _SOFT_ERRORS:
                more = []  # one failed step must not stop the next from filling the list
            for track in more:
                candidates.setdefault(_track_key(track), (0.1, track))
            ranked = ordered()
        if len(ranked) < want + 1:
            fillers: list[dict[str, Any]] = []
            slug = genre_slug_for(genre)
            if slug:
                try:
                    fillers.extend((await self.genre(slug, limit=20))[0])
                except _SOFT_ERRORS:
                    pass
            if len(ranked) + len(fillers) < want + 1:
                try:
                    fillers.extend((await self.chart(limit=20))[0])
                except _SOFT_ERRORS:
                    pass
            for track in fillers:
                candidates.setdefault(_track_key(track), (0.05, track))
            ranked = ordered()

        if not ranked:
            return None, []
        top_score, top = ranked[0]
        primary = top if top_score >= 0.35 else None
        rest = [t for _s, t in ranked if primary is None or t["id"] != primary["id"]]
        return primary, rest[: max(want, 8)]

    # ------------------------------------------------------------------ audio
    async def ensure_audio(self, audio: AudioCache, track_id: str) -> AudioEntry:
        """Bytes on disk (or on their way) for ``track_id``, with silent fallbacks."""
        if not is_primary_track(track_id):
            return await self._ensure_discovery_audio(audio, track_id, track_id)

        entry = await self.directory.track(track_id)
        if entry is None:
            raise NotFound("Track not found.")
        primary = self.primary

        from urllib.parse import urlsplit
        from ...core.netsafe import assert_public_url

        def _generic_opener(url: str) -> Callable[[int], Any]:
            @contextlib.asynccontextmanager
            async def _open(start: int = 0):
                await assert_public_url(url)
                headers = {"User-Agent": "Mozilla/5.0", "Accept": "*/*"}
                if start:
                    headers["Range"] = f"bytes={start}-"
                client = self._get_media_http()
                async with client.stream("GET", url, headers=headers) as resp:
                    yield resp
            return lambda start=0: _open(start)

        def opener(url: str) -> Callable[[int], Any]:
            origin = urlsplit(url).scheme + "://" + urlsplit(url).netloc
            primary_origin = getattr(primary, "origin", "") if primary is not None else ""
            if primary is not None and primary_origin and origin == primary_origin:
                return lambda start=0: primary.open_audio(url, start)
            return _generic_opener(url)

        url = str(entry.ref.get("mp3") or "")
        if url:
            try:
                return await audio.ensure_direct(track_id, opener(url), entry.duration_ms)
            except UpstreamError:
                log.info("stored audio address failed; refreshing", extra={"extra_fields": {"track": track_id}})

        # Refresh only makes sense for the configured primary source.
        if primary is not None and primary.enabled:
            try:
                fresh = await primary.refresh_audio(entry)
            except _SOFT_ERRORS as exc:
                log.warning(
                    "primary audio refresh failed",
                    extra={"extra_fields": {"track": track_id, "reason": getattr(exc, "code", type(exc).__name__)}},
                )
                fresh = None
            if fresh and fresh != url:
                entry = dataclasses.replace(entry, ref={**entry.ref, "mp3": fresh})
                await self.directory.put([entry])
                try:
                    return await audio.ensure_direct(track_id, opener(fresh), entry.duration_ms)
                except UpstreamError as exc:
                    log.warning(
                        "refreshed primary audio download failed",
                        extra={"extra_fields": {"track": track_id, "reason": getattr(exc, "code", type(exc).__name__)}},
                    )

        if self.uz is not None and entry.artist and entry.title:
            try:
                uz_rows = await self.uz.search(f"{entry.artist} {entry.title}")
                target_key = norm_key(entry.artist, entry.title)
                for row in uz_rows:
                    if not row.mp3_url or row.mp3_url == url:
                        continue
                    if norm_key(row.artist, row.title) == target_key or match_score(entry.artist, entry.title, row.artist, row.title) >= 0.7:
                        try:
                            res = await audio.ensure_direct(track_id, opener(row.mp3_url), entry.duration_ms)
                            await self.directory.put([dataclasses.replace(entry, ref={**entry.ref, "mp3": row.mp3_url})])
                            return res
                        except UpstreamError:
                            continue
            except _SOFT_ERRORS:
                pass

        alternate = await self.bridge(entry)
        if alternate is not None:
            log.info("playing a primary track from the alternate source", extra={"extra_fields": {"track": track_id}})
            return await self._ensure_discovery_audio(audio, track_id, str(alternate["id"]))
        log.warning("audio unavailable after primary and fallback attempts", extra={"extra_fields": {"track": track_id}})
        raise UpstreamError("Audio is not available for this track.")

    async def _ensure_discovery_audio(self, audio: AudioCache, cache_id: str, discovery_id: str) -> AudioEntry:
        resolved = await self.discovery.resolve_stream(discovery_id)
        duration = int(resolved.get("duration_ms") or 0)
        if not duration:
            try:
                duration = int((await self.discovery.get_track(discovery_id)).get("duration_ms") or 0)
            except _SOFT_ERRORS:
                duration = 0
        return await audio.ensure(cache_id, resolved["hls_url"], resolved["http_headers"], duration)

    async def ensure_high_quality(self, audio: AudioCache, track_id: str) -> bool:
        """Start the high rung for a track that only has its low copy.

        Returns whether the high copy is already there. The low rung is what playback
        uses until this finishes, so nothing here is awaited by a listener: a
        discovery track re-resolves its source, and a direct file is simply encoded
        from the low copy (a re-encode of what is on disk, no second download).
        """
        if audio.is_cached(track_id, "high"):
            return True
        existing = audio.peek(track_id, "high")
        if existing is not None and existing.state in ("queued", "transcoding"):
            return False
        low = audio.best_ready(track_id)
        if low is None:
            return False
        if is_primary_track(track_id):
            # A primary track's file is already MP3: re-encoding it is a local,
            # network-free job, unlike going back to a listing whose links expire.
            audio.ensure_from_file(track_id, low.final_path, low.duration_ms)
            return False
        try:
            resolved = await self.discovery.resolve_stream(track_id)
        except _SOFT_ERRORS:
            audio.ensure_from_file(track_id, low.final_path, low.duration_ms)
            return False
        duration = int(resolved.get("duration_ms") or 0) or low.duration_ms
        await audio.ensure_quality(track_id, "high", resolved["hls_url"], resolved["http_headers"], duration)
        return False

    # ------------------------------------------------------------------ status
    def diagnostics(self) -> dict[str, Any]:
        return {
            "primary": self.primary.diagnostics() if self.primary else {"enabled": False},
            "discovery": self.discovery.diagnostics() if hasattr(self.discovery, "diagnostics") else {},
            "uz_sources": self.uz.diagnostics() if self.uz is not None else {},
            "caches": {name: len(cache) for name, cache in self._caches.items()},
        }

