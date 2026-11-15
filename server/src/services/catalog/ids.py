"""Opaque identifiers.

Discovery tracks keep their numeric ids (existing libraries and links stay valid).
Primary-source tracks get ``p`` + 16 hex characters derived from the track's
stable key, so the same recording gets the same id on every search and after a
restart, and nothing in the id reveals where it came from. Artists get ``q`` + 14.
"""

from __future__ import annotations

import hashlib
import re

from ...core.errors import NotFound

_TRACK = re.compile(r"(?:\d{1,20}|p[0-9a-f]{16})")
_ARTIST = re.compile(r"(?:\d{1,20}|q[0-9a-f]{14})")


def _digest(namespace: str, key: str, length: int) -> str:
    return hashlib.sha256(f"{namespace}|{key}".encode("utf-8")).hexdigest()[:length]


def primary_track_id(key: str) -> str:
    return "p" + _digest("track", key, 16)


def primary_artist_id(key: str) -> str:
    return "q" + _digest("artist", key, 14)


def is_primary_track(track_id: str) -> bool:
    return track_id.startswith("p")


def is_primary_artist(artist_id: str) -> bool:
    return artist_id.startswith("q")


def validate_track_id(value: str) -> str:
    """Reject anything that is not one of our own ids (also an SSRF guard)."""
    if not _TRACK.fullmatch(value or ""):
        raise NotFound("Malformed track id.")
    return value


def validate_artist_id(value: str) -> str:
    if not _ARTIST.fullmatch(value or ""):
        raise NotFound("Malformed artist id.")
    return value
