"""Genre pages, free-text genre mapping, and the engagement score used to rank lists.

The genre pages are fixed (``GENRES``). Catalogue genre strings are free
text ("Hip-hop & Rap", "Drum & Bass"), so ``genre_slug_for`` maps one onto the
other the same way the browser does (``client/src/lib/genre.ts``): exact name or
alias first, then a substring match that only counts when exactly one genre
claims it.
"""

from __future__ import annotations

import math
from typing import Any

from ...core.errors import NotFound
from .ids import is_primary_track

GENRES: tuple[dict[str, str], ...] = (
    {"slug": "uzbek", "name": "Uzbek music", "query": "o'zbek qo'shiqlari", "blurb": "Songs and voices from Uzbekistan, from new releases to familiar favourites."},
    {"slug": "pop", "name": "Pop", "query": "pop music", "blurb": "Memorable melodies and songs to sing along to."},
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

_ALIASES: dict[str, tuple[str, ...]] = {
    "uzbek": ("uzbek", "uzbekistan", "o‘zbek", "o\'zbek", "узбек"),
    "pop": ("pop", "pop music"),
    "lofi": ("lo-fi", "lofi", "lo fi", "chillhop", "study beats"),
    "house": ("house", "deep house", "tech house", "afro house"),
    "techno": ("techno", "acid", "minimal"),
    "hiphop": ("hip hop", "hip-hop", "hiphop", "rap", "trap", "drill"),
    "electronic": ("electronic", "electronica", "edm", "idm", "bass"),
    "ambient": ("ambient", "drone", "soundscape"),
    "chill": ("chill", "downtempo", "chillout", "chill out"),
    "jazz": ("jazz", "nu jazz", "bebop"),
    "synthwave": ("synthwave", "synthpop", "retrowave", "outrun"),
    "rock": ("rock", "indie", "alternative", "metal", "punk", "shoegaze"),
    "rnb": ("r&b", "rnb", "soul", "neo soul", "neo-soul"),
    "drum-and-bass": ("drum & bass", "drum and bass", "drumandbass", "dnb", "jungle"),
}

SLUGS = frozenset(genre["slug"] for genre in GENRES)


def genre_by_slug(slug: str) -> dict[str, str]:
    for genre in GENRES:
        if genre["slug"] == slug:
            return genre
    raise NotFound("Unknown genre.")


def genre_slug_for(label: str | None) -> str | None:
    """The closest genre page for a free-text genre, or ``None`` when nothing fits."""
    if not label:
        return None
    needle = " ".join(label.lower().split())
    if not needle:
        return None
    for genre in GENRES:
        slug = genre["slug"]
        if needle == slug or needle in _ALIASES[slug]:
            return slug
    loose = [
        genre["slug"]
        for genre in GENRES
        if genre["slug"] in needle or any(alias in needle for alias in _ALIASES[genre["slug"]])
    ]
    return loose[0] if len(loose) == 1 else None


#: Primary-source tracks carry no play or like counts. Scored as zero they would sink
#: below every counted track in every ranking, so the "merge" would never show them.
#: This puts them mid-pack (about a track with a few thousand plays and some likes).
PRIMARY_BASELINE = 16.0


def engagement_score(track: dict[str, Any]) -> float:
    """Log-scaled engagement, biased toward tracks that get saved, not just played."""
    counts = (
        track.get("playback_count") or 0,
        track.get("likes_count") or 0,
        track.get("reposts_count") or 0,
        track.get("comment_count") or 0,
    )
    if not any(counts) and is_primary_track(str(track.get("id") or "")):
        return PRIMARY_BASELINE
    return (
        math.log1p(track.get("playback_count") or 0)
        + 2.2 * math.log1p(track.get("likes_count") or 0)
        + 1.8 * math.log1p(track.get("reposts_count") or 0)
        + 1.1 * math.log1p(track.get("comment_count") or 0)
    )
