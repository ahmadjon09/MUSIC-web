"""Catalog endpoints: search, tracks, artists, playlists, charts, genres."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from typing import Annotated, Any, Awaitable, Callable

from fastapi import APIRouter, Depends, Query

from ..core.errors import InvalidRequest, NotFound, UpstreamError, UpstreamTimeout
from ..models.schemas import (
    Artist,
    ArtistList,
    Playlist,
    PlaylistList,
    StreamTicket,
    Track,
    TrackPage,
    TrackList,
)
from ..services.soundcloud import SoundCloudClient, decode_cursor, encode_cursor, validate_id
from .deps import ClientDep, ServicesDep, require_origin_header

log = logging.getLogger("auralis.catalog")

router = APIRouter(dependencies=[Depends(require_origin_header)])

# --------------------------------------------------------------------------- #
# tiny TTL cache with stale-while-revalidate for hot catalog reads
# --------------------------------------------------------------------------- #
class TTLCache:
    def __init__(self, ttl: int, stale: int = 300, max_items: int = 2000) -> None:
        self.ttl = ttl
        self.stale = stale
        self.max_items = max_items
        self._data: dict[str, tuple[float, Any]] = {}
        self._fills: dict[str, asyncio.Task[Any]] = {}

    def get(self, key: str) -> tuple[bool, Any, bool]:
        item = self._data.get(key)
        if item is None:
            return False, None, False
        stamped, value = item
        age = time.time() - stamped
        if age <= self.ttl:
            return True, value, False
        if age <= self.ttl + self.stale:
            return True, value, True
        return False, None, False

    def set(self, key: str, value: Any) -> None:
        if len(self._data) >= self.max_items:
            for stale_key in list(self._data)[: self.max_items // 4]:
                self._data.pop(stale_key, None)
        self._data[key] = (time.time(), value)

    async def through(self, key: str, factory: Callable[[], Awaitable[Any]]) -> Any:
        hit, value, is_stale = self.get(key)
        if hit and not is_stale:
            return value
        if hit and is_stale:
            task = self._fills.get(key)
            if task is None or task.done():
                self._fills[key] = asyncio.create_task(self._fill(key, factory))
            return value
        task = self._fills.get(key)
        if task is None or task.done():
            task = asyncio.create_task(self._fill(key, factory))
            self._fills[key] = task
        try:
            return await asyncio.shield(task)
        finally:
            if task.done():
                self._fills.pop(key, None)

    async def _fill(self, key: str, factory: Callable[[], Awaitable[Any]]) -> Any:
        value = await factory()
        self.set(key, value)
        return value


_caches: dict[str, TTLCache] = {}


def cache_for(name: str, ttl: int) -> TTLCache:
    if name not in _caches:
        _caches[name] = TTLCache(ttl)
    return _caches[name]


def _key(*parts: object) -> str:
    return hashlib.blake2b(repr(parts).encode(), digest_size=12).hexdigest()


# --------------------------------------------------------------------------- #
# search
# --------------------------------------------------------------------------- #
@router.get("/search", response_model=TrackList | ArtistList | PlaylistList)
async def search(
    services: ServicesDep,
    client: ClientDep,
    q: Annotated[str, Query(min_length=1, max_length=120)],
    type: Annotated[str, Query(pattern="^(tracks|artists|playlists)$")] = "tracks",
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> Any:
    services.search_limiter.check(client.session.sid)
    query = q.strip()
    offset = decode_cursor(cursor)
    cache = cache_for(f"search:{type}", services.settings.search_cache_ttl_seconds)

    async def run() -> Any:
        started = time.perf_counter()
        if type == "artists":
            items, next_cursor, total = await services.soundcloud.search_artists(query, limit=limit, offset=offset)
            return ArtistList(items=[Artist(**i) for i in items], next_cursor=next_cursor, total=total)
        if type == "playlists":
            items, next_cursor, total = await services.soundcloud.search_playlists(query, limit=limit, offset=offset)
            return PlaylistList(items=[Playlist(**i) for i in items], next_cursor=next_cursor, total=total)
        items, next_cursor, total = await services.soundcloud.search_tracks(query, limit=limit, offset=offset)
        log.info("search", extra={"extra_fields": {
            "q": query[:40], "n": len(items), "ms": round((time.perf_counter() - started) * 1000, 1)
        }})
        return TrackList(items=[Track(**i) for i in items], next_cursor=next_cursor, total=total)

    return await cache.through(_key(query.lower(), type, limit, offset), run)


@router.get("/search/suggest", response_model=dict)
async def suggest(
    services: ServicesDep, client: ClientDep,
    q: Annotated[str, Query(min_length=1, max_length=80)],
) -> dict[str, Any]:
    services.search_limiter.check(client.session.sid, cost=0.5)
    cache = cache_for("suggest", services.settings.search_cache_ttl_seconds)

    async def run() -> dict[str, Any]:
        tracks, artists = await asyncio.gather(
            services.soundcloud.search_tracks(q, limit=6),
            services.soundcloud.search_artists(q, limit=3),
            return_exceptions=True,
        )
        payload: dict[str, Any] = {"tracks": [], "artists": []}
        if isinstance(tracks, tuple):
            payload["tracks"] = [Track(**t).model_dump() for t in tracks[0]]
        if isinstance(artists, tuple):
            payload["artists"] = [Artist(**a).model_dump() for a in artists[0]]
        return payload

    return await cache.through(_key("suggest", q.lower()), run)


# --------------------------------------------------------------------------- #
# tracks
# --------------------------------------------------------------------------- #
@router.get("/tracks/{track_id}", response_model=TrackPage)
async def track_detail(services: ServicesDep, client: ClientDep, track_id: str) -> TrackPage:
    services.search_limiter.check(client.session.sid, cost=0.5)
    track_id = validate_id(track_id)
    # A rights-holder block must behave exactly like a missing track: no page,
    # no metadata, nothing to play.
    if services.blocklist.blocks(track_id):
        raise NotFound("Track not found.")
    cache = cache_for("track", services.settings.track_cache_ttl_seconds)

    async def run() -> dict[str, Any]:
        return await services.soundcloud.get_track(track_id)

    payload = await cache.through(_key(track_id), run)
    return TrackPage(track=Track(**payload))


@router.get("/tracks/{track_id}/related", response_model=TrackList)
async def track_related(
    services: ServicesDep, client: ClientDep, track_id: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 12,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    track_id = validate_id(track_id)
    offset = decode_cursor(cursor)
    cache = cache_for("related", services.settings.related_cache_ttl_seconds)

    async def run() -> tuple[list[dict[str, Any]], str | None]:
        return await services.soundcloud.related(track_id, limit=limit, offset=offset)

    items, next_cursor = await cache.through(_key(track_id, limit, offset), run)
    return TrackList(items=[Track(**i) for i in items], next_cursor=next_cursor)


@router.get("/tracks/{track_id}/waveform", response_model=dict)
async def track_waveform(services: ServicesDep, client: ClientDep, track_id: str) -> dict[str, Any]:
    services.search_limiter.check(client.session.sid, cost=0.5)
    track_id = validate_id(track_id)
    cache = cache_for("waveform", 24 * 3600)

    async def run() -> dict[str, Any]:
        data = await services.soundcloud.waveform(track_id)
        return data or {"peaks": []}

    return await cache.through(_key(track_id), run)


# --------------------------------------------------------------------------- #
# artists
# --------------------------------------------------------------------------- #
@router.get("/artists/{artist_id}", response_model=Artist)
async def artist_detail(services: ServicesDep, client: ClientDep, artist_id: str) -> Artist:
    services.search_limiter.check(client.session.sid, cost=0.5)
    artist_id = validate_id(artist_id)
    cache = cache_for("artist", services.settings.track_cache_ttl_seconds)

    async def run() -> dict[str, Any]:
        return await services.soundcloud.get_artist(artist_id)

    return Artist(**await cache.through(_key(artist_id), run))


@router.get("/artists/{artist_id}/tracks", response_model=TrackList)
async def artist_tracks(
    services: ServicesDep, client: ClientDep, artist_id: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    artist_id = validate_id(artist_id)
    offset = decode_cursor(cursor)
    cache = cache_for("artist_tracks", services.settings.related_cache_ttl_seconds)

    async def run() -> tuple[list[dict[str, Any]], str | None]:
        return await services.soundcloud.artist_tracks(artist_id, limit=limit, offset=offset)

    items, next_cursor = await cache.through(_key(artist_id, limit, offset), run)
    return TrackList(items=[Track(**i) for i in items], next_cursor=next_cursor)


# --------------------------------------------------------------------------- #
# playlists
# --------------------------------------------------------------------------- #
@router.get("/playlists/{playlist_id}", response_model=Playlist)
async def playlist_detail(services: ServicesDep, client: ClientDep, playlist_id: str) -> Playlist:
    services.search_limiter.check(client.session.sid, cost=0.5)
    playlist_id = validate_id(playlist_id)
    cache = cache_for("playlist", services.settings.track_cache_ttl_seconds)

    async def run() -> dict[str, Any]:
        return await services.soundcloud.get_playlist(playlist_id)

    return Playlist(**await cache.through(_key(playlist_id), run))


# --------------------------------------------------------------------------- #
# charts / genres
# --------------------------------------------------------------------------- #
@router.get("/charts", response_model=TrackList)
async def charts(
    services: ServicesDep, client: ClientDep,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    offset = decode_cursor(cursor)
    cache = cache_for("charts", 300)

    async def run() -> tuple[list[dict[str, Any]], str | None]:
        return await services.soundcloud.chart_trending(limit=limit, offset=offset)

    items, next_cursor = await cache.through(_key("trending", limit, offset), run)
    return TrackList(items=[Track(**i) for i in items], next_cursor=next_cursor)


GENRES: tuple[dict[str, str], ...] = (
    {"slug": "lofi", "name": "Lo-Fi", "query": "lofi hip hop mix", "blurb": "Dusty drums, tape hiss and long study sessions. The genre that made background music a craft again."},
    {"slug": "house", "name": "House", "query": "house music mix", "blurb": "Four-on-the-floor from Chicago basements to festival mainstages, and everything the sound picked up along the way."},
    {"slug": "techno", "name": "Techno", "query": "techno mix", "blurb": "Machine rhythm, patient tension, and a low end that does the talking. Built for long nights and long drives."},
    {"slug": "hiphop", "name": "Hip-Hop", "query": "hip hop", "blurb": "Boom-bap, trap, drill and the endless grey area between them — the most direct line from a bedroom to a stadium."},
    {"slug": "electronic", "name": "Electronic", "query": "electronic music", "blurb": "Synths, samplers and signal processing with no obligation to be either club music or pop."},
    {"slug": "ambient", "name": "Ambient", "query": "ambient music", "blurb": "Sound as weather. Music that replaces silence instead of competing with it."},
    {"slug": "chill", "name": "Chill", "query": "chill music", "blurb": "Slow tempos and soft edges, curated for the hours that do not need a soundtrack with a plot."},
    {"slug": "jazz", "name": "Jazz", "query": "jazz", "blurb": "From standards to nu-jazz and the heavily sampled records in between — improvisation as a way of arranging."},
    {"slug": "synthwave", "name": "Synthwave", "query": "synthwave", "blurb": "Neon nostalgia: analog pads, gated drums and neon-sunset chroma, rebuilt with modern production chops."},
    {"slug": "rock", "name": "Rock", "query": "rock music", "blurb": "Guitars, live rooms and songs that are played rather than programmed."},
    {"slug": "rnb", "name": "R&B", "query": "rnb soul", "blurb": "Soulful vocals, understated groove, and production that leaves space for the voice."},
    {"slug": "drum-and-bass", "name": "Drum & Bass", "query": "drum and bass", "blurb": "Breakbeats at 174 BPM with a bassline engineered to move rooms. Jungle's direct descendant."},
)


def genre_by_slug(slug: str) -> dict[str, str]:
    for genre in GENRES:
        if genre["slug"] == slug:
            return genre
    raise NotFound("Unknown genre.")


def _engagement_score(track: dict[str, Any]) -> float:
    plays = track.get("playback_count") or 0
    likes = track.get("likes_count") or 0
    reposts = track.get("reposts_count") or 0
    comments = track.get("comment_count") or 0
    # log-scaled engagement, biased toward tracks that get saved, not just played
    import math

    return (
        math.log1p(plays)
        + 2.2 * math.log1p(likes)
        + 1.8 * math.log1p(reposts)
        + 1.1 * math.log1p(comments)
    )


@router.get("/genres", response_model=list)
async def genre_list() -> list[dict[str, str]]:
    return [{"slug": g["slug"], "name": g["name"], "blurb": g["blurb"]} for g in GENRES]


@router.get("/genres/{slug}", response_model=TrackList)
async def genre_tracks(
    services: ServicesDep, client: ClientDep, slug: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    genre = genre_by_slug(slug)
    offset = decode_cursor(cursor)
    cache = cache_for("genre", 600)

    async def run() -> tuple[list[dict[str, Any]], str | None]:
        raw, _cursor, _total = await services.soundcloud.search_tracks(
            genre["query"], limit=min(limit, 50), offset=offset
        )
        playable = [t for t in raw if t.get("playable", True)]
        playable.sort(key=_engagement_score, reverse=True)
        # The offset advances by the requested page size, not by how many rows
        # survived the playable filter: the upstream index is what the cursor
        # means, and re-deriving it from a filtered count would repeat rows.
        next_cursor = encode_cursor(offset + min(limit, 50)) if len(raw) >= min(limit, 50) else None
        return playable, next_cursor

    items, next_cursor = await cache.through(_key(slug, limit, offset), run)
    return TrackList(items=[Track(**i) for i in items], next_cursor=next_cursor)


# --------------------------------------------------------------------------- #
# recommendations
# --------------------------------------------------------------------------- #
_SEED_LIMIT = 4
_GENRE_LIMIT = 3
_EXCLUDE_LIMIT = 120
_TRACK_ID = re.compile(r"\d{1,20}")


def _parse_ids(raw: str, cap: int) -> list[str]:
    """Comma-separated SoundCloud ids, order preserved, duplicates dropped."""
    out: list[str] = []
    for part in (raw or "").split(","):
        candidate = part.strip()
        if _TRACK_ID.fullmatch(candidate) and candidate not in out:
            out.append(candidate)
    return out[:cap]


def _parse_genres(raw: str, cap: int = _GENRE_LIMIT) -> list[str]:
    known = {genre["slug"] for genre in GENRES}
    out: list[str] = []
    for part in (raw or "").split(","):
        candidate = part.strip().lower()
        if candidate in known and candidate not in out:
            out.append(candidate)
    return out[:cap]


@router.get("/recommendations", response_model=TrackList)
async def recommendations(
    services: ServicesDep,
    client: ClientDep,
    seeds: Annotated[str, Query(max_length=200)] = "",
    genres: Annotated[str, Query(max_length=120)] = "",
    exclude: Annotated[str, Query(max_length=2400)] = "",
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
) -> TrackList:
    """Tracks picked from what this listener actually plays.

    The client owns the library (local likes and history), so it sends a few
    seed ids and genre slugs; the server turns them into one ranked list. Two
    signals: tracks related to a seed the listener finished, and tracks from the
    genres they keep returning to. Seeds weigh more than genres, engagement
    breaks ties, and anything already known is filtered out here rather than in
    the browser — that keeps the payload small and the ranking honest.
    """
    services.search_limiter.check(client.session.sid, cost=1.0)
    seed_ids = _parse_ids(seeds, _SEED_LIMIT)
    genre_slugs = _parse_genres(genres)
    excluded = set(_parse_ids(exclude, _EXCLUDE_LIMIT))
    cache = cache_for("recommendations", 180)

    async def run() -> list[dict[str, Any]]:
        seed_set = set(seed_ids)

        async def from_seed(seed: str) -> list[tuple[dict[str, Any], float]]:
            try:
                items, _cursor = await services.soundcloud.related(seed, limit=limit)
            except (NotFound, UpstreamError, UpstreamTimeout):
                return []
            return [(item, 1.0) for item in items]

        async def from_genre(slug: str) -> list[tuple[dict[str, Any], float]]:
            try:
                items, _cursor, _total = await services.soundcloud.search_tracks(
                    genre_by_slug(slug)["query"], limit=limit
                )
            except (NotFound, UpstreamError, UpstreamTimeout):
                return []
            return [(item, 0.55) for item in items]

        groups = await asyncio.gather(
            *(from_seed(seed) for seed in seed_ids),
            *(from_genre(slug) for slug in genre_slugs),
            return_exceptions=True,
        )

        best: dict[str, tuple[float, dict[str, Any]]] = {}
        for group in groups:
            if isinstance(group, BaseException):
                continue
            for track, weight in group:
                track_id = str(track.get("id") or "")
                if not track_id or track_id in excluded or track_id in seed_set:
                    continue
                score = weight * 10_000 + _engagement_score(track)
                seen = best.get(track_id)
                if seen is None or score > seen[0]:
                    best[track_id] = (score, track)

        ranked = [track for _score, track in sorted(best.values(), key=lambda pair: pair[0], reverse=True)]
        if ranked:
            return ranked[:limit]
        # A brand-new listener has no seeds yet. Falling back to the chart beats
        # returning an empty shelf that looks like a broken page.
        fallback, _cursor = await services.soundcloud.chart_trending(limit=limit)
        return fallback

    items = await cache.through(_key("recs", tuple(seed_ids), tuple(genre_slugs), len(excluded), limit), run)
    return TrackList(items=[Track(**i) for i in items])


# --------------------------------------------------------------------------- #
# stream tickets + prefetch
# --------------------------------------------------------------------------- #
@router.get("/resolve/{track_id}", response_model=StreamTicket)
async def resolve_ticket(services: ServicesDep, client: ClientDep, track_id: str) -> StreamTicket:
    """Turn a track id into a short-lived, session-bound playback URL."""
    from ..core.security import make_stream_url

    track_id = validate_id(track_id)
    services.stream_limiter.check(client.session.sid, cost=0.5)
    if services.blocklist.blocks(track_id):
        raise NotFound("Track not found.")
    track = await services.soundcloud.get_track(track_id)
    if services.blocklist.blocks(track_id, (track.get("artist") or {}).get("id")):
        raise NotFound("Track not found.")
    if not track.get("playable", True):
        raise InvalidRequest("This track cannot be streamed.")
    expires = int(time.time()) + services.settings.stream_token_ttl_seconds
    return StreamTicket(
        track_id=track_id,
        stream_url=make_stream_url(services.settings, track_id, client.session.sid),
        expires_at=expires,
        duration_ms=int(track.get("duration_ms") or 0),
        prefetch_url=f"/api/v1/prefetch/{track_id}",
    )


@router.post("/prefetch/{track_id}", response_model=dict)
async def prefetch(services: ServicesDep, client: ClientDep, track_id: str) -> dict[str, Any]:
    """Warm the resolve + transcode cache for the next track in the queue."""
    track_id = validate_id(track_id)
    services.stream_limiter.check(client.session.sid, cost=0.2)
    if services.audio.is_cached(track_id) or services.audio.peek(track_id) is not None:
        return {"status": "cached", "track_id": track_id}
    resolved = await services.soundcloud.resolve_stream(track_id)
    await services.audio.ensure(track_id, resolved["hls_url"], resolved["http_headers"])
    return {"status": "warming", "track_id": track_id}
