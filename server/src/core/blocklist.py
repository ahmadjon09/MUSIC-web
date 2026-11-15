"""Rights-holder blocklist, enforced at resolve time.

A block must stop audio and stop metadata, not just hide a link: if a track is
blocked, ``/tracks/{id}`` must 404 and ``/resolve/{id}`` must refuse, otherwise the
client could still mint a playable URL. Enforcement therefore sits in the two
places that matter — track lookup and stream resolution — rather than in the
response mapper.

The list is a small JSON file so a notice can be actioned by editing one file:

    {"tracks": ["123456"], "artists": ["98765"], "reasons": {"123456": "DMCA 2026-11-07"}}

Entries are strings because catalogue ids are integers or opaque tokens and comparing them as
strings keeps the file human-editable. An artist block applies to every track by
that artist, which is what a repeat-notice pattern needs.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field

log = logging.getLogger("auralis.blocklist")


@dataclass(frozen=True)
class Blocklist:
    tracks: frozenset[str] = field(default_factory=frozenset)
    artists: frozenset[str] = field(default_factory=frozenset)
    reasons: dict[str, str] = field(default_factory=dict)

    @property
    def empty(self) -> bool:
        return not self.tracks and not self.artists

    def blocks(self, track_id: str | int | None, artist_id: str | int | None = None) -> bool:
        if track_id is not None and str(track_id) in self.tracks:
            return True
        return artist_id is not None and str(artist_id) in self.artists

    def reason(self, track_id: str | int) -> str:
        return self.reasons.get(str(track_id), "not available")


def load_blocklist(path: str) -> Blocklist:
    """Read the blocklist; a missing or broken file means an empty list.

    A parse error must not take the API down, but it must be loud: silently
    ignoring a malformed blocklist would mean serving content a rights holder
    asked us to stop serving.
    """
    if not path:
        return Blocklist()
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
    except FileNotFoundError:
        return Blocklist()
    except (OSError, ValueError) as exc:
        log.error("blocklist at %s is unreadable (%s); continuing with an empty list", path, exc)
        return Blocklist()

    def _ids(key: str) -> frozenset[str]:
        values = raw.get(key) or []
        if not isinstance(values, list):
            log.error("blocklist field %r must be a list", key)
            return frozenset()
        return frozenset(str(item) for item in values)

    reasons = raw.get("reasons") or {}
    if not isinstance(reasons, dict):
        reasons = {}

    blocklist = Blocklist(
        tracks=_ids("tracks"),
        artists=_ids("artists"),
        reasons={str(k): str(v) for k, v in reasons.items()},
    )
    if not blocklist.empty:
        log.info(
            "blocklist loaded",
            extra={"extra_fields": {"tracks": len(blocklist.tracks), "artists": len(blocklist.artists)}},
        )
    return blocklist


def default_path() -> str:
    """Locate blocklist.json next to the server root, independent of cwd."""
    here = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return os.path.join(here, "blocklist.json")
