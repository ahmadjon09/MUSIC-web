"""Catalogue endpoints: search, tracks, artists, playlists, charts, genres, recommendations.

Every handler is thin: validate, rate-limit, call ``Catalog`` (which merges the
primary source with discovery, caches, and falls back silently) and shape the
response. Nothing here knows where a track came from.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response

from ..core.errors import InvalidRequest, NotFound
from ..models.schemas import (
    Artist,
    ArtistList,
    Playlist,
    PlaylistList,
    StreamTicket,
    Track,
    TrackList,
    TrackPage,
)
from ..services.catalog.genres import GENRES, SLUGS
from ..services.catalog.ids import is_primary_track, validate_artist_id, validate_track_id
from ..services.discovery import validate_id
from .deps import CatalogDep, ClientDep, OptionalUserDep, ServicesDep, require_origin_header

log = logging.getLogger("auralis.catalog")

router = APIRouter(dependencies=[Depends(require_origin_header)])


def _track_list(items: list[dict[str, Any]], next_cursor: str | None, total: int | None = None) -> TrackList:
    return TrackList(items=[Track(**i) for i in items], next_cursor=next_cursor, total=total)


# --------------------------------------------------------------------------- #
# search
# --------------------------------------------------------------------------- #
@router.get("/search", response_model=TrackList | ArtistList | PlaylistList)
async def search(
    services: ServicesDep,
    client: ClientDep,
    catalog: CatalogDep,
    user: OptionalUserDep,
    response: Response,
    q: Annotated[str, Query(min_length=1, max_length=120)],
    type: Annotated[str, Query(pattern="^(tracks|artists|playlists)$")] = "tracks",
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> Any:
    services.search_limiter.check(client.session.sid)
    query = " ".join(q.split())
    if not query:
        raise InvalidRequest("Enter something to search for.")
    started = time.perf_counter()

    if type == "artists":
        items, next_cursor, total = await catalog.search_artists(query, limit=limit, cursor=cursor)
        response.headers["X-Auralis-Source"] = catalog.source_header()
        return ArtistList(items=[Artist(**i) for i in items], next_cursor=next_cursor, total=total)
    if type == "playlists":
        items, next_cursor, total = await catalog.search_playlists(query, limit=limit, cursor=cursor)
        response.headers["X-Auralis-Source"] = catalog.source_header()
        return PlaylistList(items=[Playlist(**i) for i in items], next_cursor=next_cursor, total=total)

    items, next_cursor, total = await catalog.search_tracks(query, limit=limit, cursor=cursor)
    sources = catalog.source_header()
    response.headers["X-Auralis-Source"] = sources
    primary_count = sum(1 for item in items if is_primary_track(str(item.get("id") or "")))
    log.info("search", extra={"extra_fields": {
        "q": query[:40],
        "n": len(items),
        "primary": primary_count,
        "sources": sources,
        "ms": round((time.perf_counter() - started) * 1000, 1),
    }})
    if user is not None and cursor is None and services.accounts is not None:
        # Search patterns feed the recommender. A failed write never fails the search.
        try:
            await services.accounts.record_events(user.id, [{"type": "search", "q": query}])
        except Exception:  # noqa: BLE001
            log.exception("could not record a search")
    return _track_list(items, next_cursor, total)


@router.get("/search/suggest", response_model=dict)
async def suggest(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep,
    q: Annotated[str, Query(min_length=1, max_length=80)],
) -> dict[str, Any]:
    services.search_limiter.check(client.session.sid, cost=0.5)
    payload = await catalog.suggest(" ".join(q.split()))
    return {
        "tracks": [Track(**t).model_dump() for t in payload["tracks"]],
        "artists": [Artist(**a).model_dump() for a in payload["artists"]],
    }


# --------------------------------------------------------------------------- #
# tracks
# --------------------------------------------------------------------------- #
@router.get("/tracks/{track_id}", response_model=TrackPage)
async def track_detail(services: ServicesDep, client: ClientDep, catalog: CatalogDep, response: Response, track_id: str) -> TrackPage:
    services.search_limiter.check(client.session.sid, cost=0.5)
    track_id = validate_track_id(track_id)
    # A rights-holder block must behave exactly like a missing track: no page,
    # no metadata, nothing to play.
    if services.blocklist.blocks(track_id):
        raise NotFound("Track not found.")
    payload = await catalog.get_track(track_id)
    if services.blocklist.blocks(track_id, (payload.get("artist") or {}).get("id")):
        raise NotFound("Track not found.")
    response.headers["Cache-Control"] = "public, max-age=120, stale-while-revalidate=600"
    return TrackPage(track=Track(**payload))


@router.get("/tracks/{track_id}/related", response_model=TrackList)
async def track_related(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep, response: Response, track_id: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 12,
    cursor: str | None = None,
) -> TrackList:
    """A deep, pageable related list: it keeps going until the pool is spent."""
    services.search_limiter.check(client.session.sid, cost=0.5)
    track_id = validate_track_id(track_id)
    items, next_cursor = await catalog.related(track_id, limit=limit, cursor=cursor)
    response.headers["X-Auralis-Source"] = catalog.source_header()
    blocked = services.blocklist
    if not blocked.empty:
        items = [t for t in items if not blocked.blocks(t.get("id"), (t.get("artist") or {}).get("id"))]
    return _track_list(items, next_cursor)


@router.get("/tracks/{track_id}/waveform", response_model=dict)
async def track_waveform(services: ServicesDep, client: ClientDep, catalog: CatalogDep, track_id: str) -> dict[str, Any]:
    services.search_limiter.check(client.session.sid, cost=0.5)
    return await catalog.waveform(validate_track_id(track_id))


@router.post("/tracks/lookup", response_model=TrackList)
async def track_lookup(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep, body: dict[str, Any],
) -> TrackList:
    """Resolve a batch of track ids (a library or a playlist) in one request."""
    services.search_limiter.check(client.session.sid, cost=1.0)
    raw = body.get("ids") if isinstance(body, dict) else None
    if not isinstance(raw, list):
        raise InvalidRequest("Send {\"ids\": [...]}.")
    if len(raw) > 60:
        raise InvalidRequest("Send at most 60 ids per request.")
    ids: list[str] = []
    for value in raw:
        try:
            candidate = validate_track_id(str(value))
        except NotFound:
            continue
        if candidate not in ids:
            ids.append(candidate)
    return _track_list(await catalog.get_tracks(ids), None)


# --------------------------------------------------------------------------- #
# artists
# --------------------------------------------------------------------------- #
@router.get("/artists/{artist_id}", response_model=Artist)
async def artist_detail(services: ServicesDep, client: ClientDep, catalog: CatalogDep, artist_id: str) -> Artist:
    services.search_limiter.check(client.session.sid, cost=0.5)
    return Artist(**await catalog.get_artist(validate_artist_id(artist_id)))


@router.get("/artists/{artist_id}/tracks", response_model=TrackList)
async def artist_tracks(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep, artist_id: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    items, next_cursor = await catalog.artist_tracks(validate_artist_id(artist_id), limit=limit, cursor=cursor)
    return _track_list(items, next_cursor)


# --------------------------------------------------------------------------- #
# playlists
# --------------------------------------------------------------------------- #
@router.get("/playlists/{playlist_id}", response_model=Playlist)
async def playlist_detail(services: ServicesDep, client: ClientDep, catalog: CatalogDep, playlist_id: str) -> Playlist:
    services.search_limiter.check(client.session.sid, cost=0.5)
    return Playlist(**await catalog.get_playlist(validate_id(playlist_id)))


@router.get("/playlists/{playlist_id}/related", response_model=TrackList)
async def playlist_related(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep, playlist_id: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> TrackList:
    """More like this playlist: pageable, never repeats a track already in it."""
    services.search_limiter.check(client.session.sid, cost=0.5)
    items, next_cursor = await catalog.playlist_related(validate_id(playlist_id), limit=limit, cursor=cursor)
    return _track_list(items, next_cursor)


# --------------------------------------------------------------------------- #
# charts / genres
# --------------------------------------------------------------------------- #
@router.get("/charts", response_model=TrackList)
async def charts(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep, response: Response,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    items, next_cursor = await catalog.chart(limit=limit, cursor=cursor)
    response.headers["X-Auralis-Source"] = catalog.source_header()
    response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=300"
    return _track_list(items, next_cursor)


@router.get("/genres", response_model=list)
async def genre_list(response: Response) -> list[dict[str, str]]:
    response.headers["Cache-Control"] = "public, max-age=3600"
    return [{"slug": g["slug"], "name": g["name"], "blurb": g["blurb"]} for g in GENRES]


@router.get("/genres/{slug}", response_model=TrackList)
async def genre_tracks(
    services: ServicesDep, client: ClientDep, catalog: CatalogDep, response: Response, slug: str,
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> TrackList:
    services.search_limiter.check(client.session.sid, cost=0.5)
    items, next_cursor = await catalog.genre(slug, limit=limit, cursor=cursor)
    response.headers["X-Auralis-Source"] = catalog.source_header()
    response.headers["Cache-Control"] = "public, max-age=120, stale-while-revalidate=600"
    return _track_list(items, next_cursor)


# --------------------------------------------------------------------------- #
# recommendations
# --------------------------------------------------------------------------- #
_SEED_LIMIT = 6
_GENRE_LIMIT = 3
_EXCLUDE_LIMIT = 120
_TRACK_ID = re.compile(r"(?:\d{1,20}|p[0-9a-f]{16})")


def _parse_ids(raw: str, cap: int) -> list[str]:
    """Comma-separated track ids, order preserved, duplicates dropped."""
    out: list[str] = []
    for part in (raw or "").split(","):
        candidate = part.strip()
        if _TRACK_ID.fullmatch(candidate) and candidate not in out:
            out.append(candidate)
    return out[:cap]


def _parse_genres(raw: str, cap: int = _GENRE_LIMIT) -> list[str]:
    out: list[str] = []
    for part in (raw or "").split(","):
        candidate = part.strip().lower()
        if candidate in SLUGS and candidate not in out:
            out.append(candidate)
    return out[:cap]


@router.get("/recommendations", response_model=TrackList)
async def recommendations(
    services: ServicesDep,
    client: ClientDep,
    user: OptionalUserDep,
    response: Response,
    seeds: Annotated[str, Query(max_length=200)] = "",
    genres: Annotated[str, Query(max_length=120)] = "",
    exclude: Annotated[str, Query(max_length=2400)] = "",
    limit: Annotated[int, Query(ge=1, le=50)] = 24,
    cursor: str | None = None,
) -> TrackList:
    """Tracks picked from what this listener actually plays.

    Two sources of taste merge here. The browser sends a few seed ids and genre
    slugs from its local library, so anonymous listeners get personal shelves; a
    signed-in listener also brings the history the server has stored (full listens,
    skips, likes, searches). Seeds weigh more than genres, engagement breaks ties,
    and anything already heard is filtered out server-side.
    """
    services.search_limiter.check(client.session.sid, cost=1.0)
    # A signed-in listener's list comes from their stored history, so no shared cache
    # (the edge, a proxy) may keep it for anyone else. The anonymous variant varies
    # on the account header for the same reason.
    response.headers["Vary"] = "X-Auth-Token"
    if user is not None:
        response.headers["Cache-Control"] = "private, no-store"
    if services.recommender is None:
        return TrackList(items=[])
    items, next_cursor = await services.recommender.recommend(
        user_id=user.id if user else None,
        seeds=_parse_ids(seeds, _SEED_LIMIT),
        genres=_parse_genres(genres),
        exclude=set(_parse_ids(exclude, _EXCLUDE_LIMIT)),
        limit=limit,
        cursor=cursor,
    )
    if services.catalog is not None:
        response.headers["X-Auralis-Source"] = services.catalog.source_header()
    return _track_list(items, next_cursor)


# --------------------------------------------------------------------------- #
# stream tickets + prefetch
# --------------------------------------------------------------------------- #
_QUALITY_RE = re.compile(r"^(low|high|auto)$")


@router.get("/resolve/{track_id}", response_model=StreamTicket)
async def resolve_ticket(
    request: Request,
    services: ServicesDep,
    client: ClientDep,
    catalog: CatalogDep,
    track_id: str,
    quality: Annotated[str, Query(pattern="^(low|high|auto)$")] = "auto",
) -> StreamTicket:
    """Turn a track id into a short-lived, session-bound playback URL.

    The ticket always points at this process: one server serves both the JSON
    and the audio, so there is no second address to choose between.

    ``quality=high`` asks for the 192 kb/s copy. When it is not on disk yet the
    ticket still answers at once with the 96 kb/s copy (``quality_ready: false``)
    and the high one is encoded in the background; ``auto`` remembers the last
    choice of the caller's player, which sends it on every resolve.
    """
    from ..core.security import make_download_url, make_stream_url

    track_id = validate_track_id(track_id)
    services.stream_limiter.check(client.session.sid, cost=0.5)
    if services.blocklist.blocks(track_id):
        raise NotFound("Track not found.")
    wanted = quality
    if wanted == "auto":
        header = (request.headers.get("x-auralis-quality") or "").strip().lower()
        wanted = header if _QUALITY_RE.match(header or "") and header != "auto" else "low"
    track = await catalog.get_track(track_id)
    if services.blocklist.blocks(track_id, (track.get("artist") or {}).get("id")):
        raise NotFound("Track not found.")
    if not track.get("playable", True):
        raise InvalidRequest("This track cannot be streamed.")
    sid = client.session.sid
    expires = int(time.time()) + services.settings.stream_token_ttl_seconds
    # A high request that is not ready yet still gets the low copy now, so a
    # listener never waits on an encode; the high copy is picked up next resolve.
    high_ready = wanted == "high" and await catalog.ensure_high_quality(services.audio, track_id)
    rung = "high" if high_ready else "low"
    stream_url = make_stream_url(services.settings, track_id, sid, expires, quality=rung)
    return StreamTicket(
        track_id=track_id,
        stream_url=stream_url,
        expires_at=expires,
        duration_ms=int(track.get("duration_ms") or 0),
        prefetch_url=f"/api/v1/prefetch/{track_id}",
        quality=rung,
        quality_ready=wanted != "high" or high_ready,
        download_url=make_download_url(services.settings, track_id, sid, expires, quality=rung),
    )


@router.post("/prefetch/{track_id}", response_model=dict)
async def prefetch(services: ServicesDep, client: ClientDep, catalog: CatalogDep, track_id: str) -> dict[str, Any]:
    """Warm the audio cache for the next track in the queue.

    Answers at once: the work continues in the background, and a failure there is
    silent because playback will retry (and fall back) when the track is reached.
    """
    track_id = validate_track_id(track_id)
    services.stream_limiter.check(client.session.sid, cost=0.2)
    if services.blocklist.blocks(track_id):
        raise NotFound("Track not found.")
    if services.audio.is_cached(track_id) or services.audio.peek(track_id) is not None:
        return {"status": "cached", "track_id": track_id}

    async def warm() -> None:
        try:
            await catalog.ensure_audio(services.audio, track_id)
        except Exception as exc:  # noqa: BLE001 - prefetch is best effort
            log.info("prefetch skipped", extra={"extra_fields": {"track": track_id, "why": type(exc).__name__}})

    task = asyncio.create_task(warm())
    services.background.add(task)
    task.add_done_callback(services.background.discard)
    return {"status": "warming", "track_id": track_id}
