"""The canonical track object, whichever source produced it.

``Track`` in ``models/schemas.py`` is the published contract. Primary-source rows
are mapped onto it here; discovery tracks are passed through ``publish`` so no
field that points at an upstream (permalink, waveform, image host) reaches a
client. Images are always served from our own ``/api/v1/art`` endpoint.
"""

from __future__ import annotations

from typing import Any

from .directory import DirArtist, DirTrack
from .ids import primary_artist_id, primary_track_id
from .parser import Row
from .text import fold, slugify

ART_SIZES = {"sm": "small", "md": "medium", "lg": "large"}


def art_paths(track_id: str) -> dict[str, str]:
    base = f"/api/v1/art/{track_id}"
    return {
        "small": f"{base}?s=sm",
        "medium": f"{base}?s=md",
        "large": f"{base}?s=lg",
        "crop": f"{base}?s=md",
    }


def artist_art_path(artist_id: str) -> str:
    return f"/api/v1/art/artist/{artist_id}"


def blank_track() -> dict[str, Any]:
    return {
        "id": "", "title": "", "artist": {}, "artwork": {},
        "duration_ms": 0, "genre": None, "playable": True,
        "playback_count": 0, "likes_count": 0, "reposts_count": 0, "comment_count": 0,
        "download_count": 0, "created_at": None, "display_date": None, "description": "",
        "tags": [], "permalink_url": "", "license": None, "label": None, "isrc": None,
        "album": None, "waveform_url": None, "user_favorite": False,
    }


def primary_ids(row: Row) -> tuple[str, str]:
    """``(track_id, artist_id)`` for a parsed row."""
    track_id = primary_track_id(row.key)
    # Artist IDs must not depend on whether a particular listing happened to
    # include an artist-page link. The same artist can appear on track and search
    # pages with different link markup.
    artist_key = "name:" + fold(row.artist) if row.artist else ""
    return track_id, (primary_artist_id(artist_key) if artist_key else "")


def primary_track(row: Row, max_duration_ms: int = 0) -> tuple[dict[str, Any], DirTrack, DirArtist | None]:
    """Map a parsed row to the published track, plus its directory entries."""
    track_id, artist_id = primary_ids(row)
    artist_name = row.artist or "Unknown artist"
    permalink = slugify(row.artist) if row.artist else ""
    duration_ms = row.duration_s * 1000
    payload = blank_track()
    payload.update(
        id=track_id,
        title=row.title,
        artist={
            "id": artist_id,
            "username": artist_name,
            "permalink": permalink,
            "avatar_url": artist_art_path(artist_id) if artist_id else None,
            "verified": False,
        },
        artwork=art_paths(track_id),
        duration_ms=duration_ms,
        playable=not (max_duration_ms and duration_ms > max_duration_ms),
    )
    entry = DirTrack(
        id=track_id,
        source="p",
        title=row.title,
        artist=artist_name,
        artist_id=artist_id,
        duration_ms=duration_ms,
        art_url=row.image_url,
        ref={"mp3": row.mp3_url, "page": row.page_path, "artist_page": row.artist_path, "key": row.key},
    )
    artist_entry = (
        DirArtist(
            id=artist_id, source="p", name=artist_name, permalink=permalink,
            ref={"page": row.artist_path},
        )
        if artist_id
        else None
    )
    return payload, entry, artist_entry


def publish_discovery(track: dict[str, Any]) -> tuple[dict[str, Any], DirTrack, DirArtist | None]:
    """Make a discovery track safe to publish and register it in the directory."""
    track_id = str(track.get("id") or "")
    artist = dict(track.get("artist") or {})
    artist_id = str(artist.get("id") or "")
    artwork = track.get("artwork") or {}
    art_source = artwork.get("large") or artwork.get("medium") or artwork.get("small")
    avatar_source = artist.get("avatar_url")

    out = dict(track)
    out["artwork"] = art_paths(track_id)
    out["permalink_url"] = ""
    out["waveform_url"] = None
    artist["avatar_url"] = artist_art_path(artist_id) if artist_id else None
    out["artist"] = artist

    entry = DirTrack(
        id=track_id, source="d", title=str(track.get("title") or ""),
        artist=str(artist.get("username") or ""), artist_id=artist_id,
        duration_ms=int(track.get("duration_ms") or 0), genre=track.get("genre"),
        art_url=art_source, ref={},
    )
    artist_entry = (
        DirArtist(
            id=artist_id, source="d", name=str(artist.get("username") or ""),
            permalink=str(artist.get("permalink") or ""), art_url=avatar_source, ref={},
        )
        if artist_id
        else None
    )
    return out, entry, artist_entry


def publish_discovery_artist(artist: dict[str, Any]) -> dict[str, Any]:
    out = dict(artist)
    artist_id = str(artist.get("id") or "")
    out["avatar_url"] = artist_art_path(artist_id) if artist_id else None
    out["banner_url"] = None
    out["permalink_url"] = ""
    return out


def from_directory(entry: DirTrack, max_duration_ms: int = 0) -> dict[str, Any]:
    """Rebuild a published track from a directory entry (library, history)."""
    payload = blank_track()
    payload.update(
        id=entry.id,
        title=entry.title,
        artist={
            "id": entry.artist_id,
            "username": entry.artist or "Unknown artist",
            "permalink": slugify(entry.artist) if entry.artist else "",
            "avatar_url": artist_art_path(entry.artist_id) if entry.artist_id else None,
            "verified": False,
        },
        artwork=art_paths(entry.id),
        duration_ms=entry.duration_ms,
        genre=entry.genre,
        playable=not (max_duration_ms and entry.duration_ms > max_duration_ms),
    )
    return payload


def publish_playlist(playlist: dict[str, Any], sign: Any) -> dict[str, Any]:
    """Playlist cover and member art go through our own address, never the origin's."""
    out = dict(playlist)
    cover = playlist.get("artwork")
    out["artwork"] = sign(cover) if cover else None
    artist = dict(playlist.get("artist") or {})
    artist_id = str(artist.get("id") or "")
    artist["avatar_url"] = artist_art_path(artist_id) if artist_id else None
    out["artist"] = artist
    out["permalink_url"] = ""
    return out
