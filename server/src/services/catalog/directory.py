"""The track directory: every track and artist this server has shown, by opaque id.

It does three jobs that used to be impossible:

* **Resolve an id back to a source.** A primary-source id is a hash; the audio
  address, the song page and the artist page it came from are stored here, so the
  stream and artist endpoints can find them (and refresh a stale audio address).
* **Render history and likes.** A listener's library stores ids; the directory
  turns them back into titles and covers without asking an upstream again.
* **Feed art.** The cover address for each track lives here until the artwork
  service has fetched and cached the image.

Reads hit a bounded in-memory LRU first, then SQLite. Writes update the LRU at
once and are persisted in one transaction per batch; an unchanged row seen again
within an hour is not rewritten, so a cached search page costs no disk writes.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Iterable

from ...core.db import Database

log = logging.getLogger("auralis.directory")

REWRITE_AFTER_SECONDS = 3600


@dataclass
class DirTrack:
    id: str
    source: str  # "p" primary | "d" discovery
    title: str
    artist: str
    artist_id: str = ""
    duration_ms: int = 0
    genre: str | None = None
    art_url: str | None = None
    ref: dict[str, Any] = field(default_factory=dict)
    seen_at: float = 0.0


@dataclass
class DirArtist:
    id: str
    source: str
    name: str
    permalink: str = ""
    art_url: str | None = None
    ref: dict[str, Any] = field(default_factory=dict)
    seen_at: float = 0.0


class TrackDirectory:
    def __init__(self, db: Database | None = None, *, max_items: int = 20_000) -> None:
        self.db = db
        self.max_items = max_items
        self._tracks: OrderedDict[str, DirTrack] = OrderedDict()
        self._artists: OrderedDict[str, DirArtist] = OrderedDict()
        self._bg_tasks: set[asyncio.Task[Any]] = set()

    # ------------------------------------------------------------------ memory
    def _touch(self, store: OrderedDict, key: str, value: Any) -> None:
        store[key] = value
        store.move_to_end(key)
        while len(store) > self.max_items:
            store.popitem(last=False)

    def peek_track(self, track_id: str) -> DirTrack | None:
        entry = self._tracks.get(track_id)
        if entry is not None:
            self._tracks.move_to_end(track_id)
        return entry

    def peek_artist(self, artist_id: str) -> DirArtist | None:
        entry = self._artists.get(artist_id)
        if entry is not None:
            self._artists.move_to_end(artist_id)
        return entry

    # ------------------------------------------------------------------ writes
    async def put(
        self, tracks: Iterable[DirTrack] = (), artists: Iterable[DirArtist] = ()
    ) -> None:
        now = time.time()
        dirty_tracks: list[DirTrack] = []
        dirty_artists: list[DirArtist] = []
        for track in tracks:
            old = self._tracks.get(track.id)
            track.seen_at = now
            if old is not None and track.art_url is None:
                track.art_url = old.art_url
            # A re-parse that could not read a duration (drifted layout, a card
            # without a time) must not erase one already known for this track.
            if track.duration_ms <= 0 and old is not None and old.duration_ms > 0:
                track.duration_ms = old.duration_ms
            changed = (
                old is None
                or old.title != track.title
                or old.artist != track.artist
                or old.ref != track.ref
                or old.duration_ms != track.duration_ms
                or old.art_url != track.art_url
                or now - old.seen_at > REWRITE_AFTER_SECONDS
            )
            self._touch(self._tracks, track.id, track)
            if changed:
                dirty_tracks.append(track)
        for artist in artists:
            old_artist = self._artists.get(artist.id)
            artist.seen_at = now
            if old_artist is not None and artist.art_url is None:
                artist.art_url = old_artist.art_url
            changed_artist = (
                old_artist is None
                or old_artist.name != artist.name
                or old_artist.ref != artist.ref
                or now - old_artist.seen_at > REWRITE_AFTER_SECONDS
            )
            self._touch(self._artists, artist.id, artist)
            if changed_artist:
                dirty_artists.append(artist)
        if self.db is None or not (dirty_tracks or dirty_artists):
            return
        if getattr(self.db, "_is_pg", False):
            async def _bg_persist() -> None:
                try:
                    await self.db.write(lambda conn: self._persist(conn, dirty_tracks, dirty_artists, now))
                except Exception:  # noqa: BLE001 - the directory is a cache: never fail a request over it
                    log.exception("directory background write failed")

            task = asyncio.create_task(_bg_persist())
            self._bg_tasks.add(task)
            task.add_done_callback(self._bg_tasks.discard)
            return
        try:
            await self.db.write(lambda conn: self._persist(conn, dirty_tracks, dirty_artists, now))
        except Exception:  # noqa: BLE001 - the directory is a cache: never fail a request over it
            log.exception("directory write failed")

    async def flush(self) -> None:
        if self._bg_tasks:
            await asyncio.gather(*list(self._bg_tasks), return_exceptions=True)

    @staticmethod
    def _persist(conn: Any, tracks: list[DirTrack], artists: list[DirArtist], now: float) -> None:
        stamp = int(now)
        conn.executemany(
            """
            INSERT INTO tracks(id, source, title, artist, artist_id, duration_ms, genre, art_url, ref, first_seen, last_seen)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title, artist = excluded.artist, artist_id = excluded.artist_id,
                duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE tracks.duration_ms END,
                genre = COALESCE(excluded.genre, tracks.genre),
                art_url = COALESCE(excluded.art_url, tracks.art_url),
                ref = excluded.ref, last_seen = excluded.last_seen
            """,
            [
                (t.id, t.source, t.title, t.artist, t.artist_id, t.duration_ms, t.genre, t.art_url,
                 json.dumps(t.ref, separators=(",", ":")), stamp, stamp)
                for t in tracks
            ],
        )
        conn.executemany(
            """
            INSERT INTO artists(id, source, name, permalink, art_url, ref, last_seen)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, permalink = excluded.permalink,
                art_url = COALESCE(excluded.art_url, artists.art_url),
                ref = excluded.ref, last_seen = excluded.last_seen
            """,
            [
                (a.id, a.source, a.name, a.permalink, a.art_url, json.dumps(a.ref, separators=(",", ":")), stamp)
                for a in artists
            ],
        )

    async def set_track_art(self, track_id: str, art_url: str) -> None:
        entry = self._tracks.get(track_id)
        if entry is not None:
            entry.art_url = art_url
        if self.db is not None:
            await self.db.write(lambda c: c.execute("UPDATE tracks SET art_url = ? WHERE id = ?", (art_url, track_id)))

    async def set_track_duration(self, track_id: str, duration_ms: int) -> None:
        """Record a duration measured from the audio itself (never 0, never a downgrade)."""
        if duration_ms <= 0:
            return
        entry = self._tracks.get(track_id)
        if entry is not None:
            if entry.duration_ms > 0:
                return
            entry.duration_ms = duration_ms
        if self.db is not None:
            await self.db.write(
                lambda c: c.execute(
                    "UPDATE tracks SET duration_ms = ? WHERE id = ? AND duration_ms <= 0",
                    (duration_ms, track_id),
                )
            )

    # ------------------------------------------------------------------ reads
    async def track(self, track_id: str) -> DirTrack | None:
        entry = self.peek_track(track_id)
        if entry is not None or self.db is None:
            return entry
        rows = await self.db.read(
            lambda c: c.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchall()
        )
        if not rows:
            return None
        loaded = self._row_to_track(rows[0])
        self._touch(self._tracks, loaded.id, loaded)
        return loaded

    async def tracks(self, ids: Iterable[str]) -> dict[str, DirTrack]:
        """Bulk lookup used to render a library; unknown ids are simply absent."""
        wanted = list(dict.fromkeys(ids))
        found: dict[str, DirTrack] = {}
        missing: list[str] = []
        for track_id in wanted:
            entry = self.peek_track(track_id)
            if entry is not None:
                found[track_id] = entry
            else:
                missing.append(track_id)
        if missing and self.db is not None:
            for start in range(0, len(missing), 400):
                batch = missing[start : start + 400]
                marks = ",".join("?" * len(batch))
                rows = await self.db.read(
                    lambda c, b=batch, m=marks: c.execute(f"SELECT * FROM tracks WHERE id IN ({m})", b).fetchall()
                )
                for row in rows:
                    loaded = self._row_to_track(row)
                    self._touch(self._tracks, loaded.id, loaded)
                    found[loaded.id] = loaded
        return found

    async def artist(self, artist_id: str) -> DirArtist | None:
        entry = self.peek_artist(artist_id)
        if entry is not None or self.db is None:
            return entry
        rows = await self.db.read(
            lambda c: c.execute("SELECT * FROM artists WHERE id = ?", (artist_id,)).fetchall()
        )
        if not rows:
            return None
        row = rows[0]
        loaded = DirArtist(
            id=row["id"], source=row["source"], name=row["name"], permalink=row["permalink"],
            art_url=row["art_url"], ref=_loads(row["ref"]), seen_at=float(row["last_seen"]),
        )
        self._touch(self._artists, loaded.id, loaded)
        return loaded

    @staticmethod
    def _row_to_track(row: Any) -> DirTrack:
        return DirTrack(
            id=row["id"], source=row["source"], title=row["title"], artist=row["artist"],
            artist_id=row["artist_id"], duration_ms=row["duration_ms"], genre=row["genre"],
            art_url=row["art_url"], ref=_loads(row["ref"]), seen_at=float(row["last_seen"]),
        )

    # ------------------------------------------------------------------ housekeeping
    async def prune(self, older_than_days: int = 180) -> int:
        """Forget tracks nobody has seen or saved in a long time."""
        if self.db is None:
            return 0
        cutoff = int(time.time()) - older_than_days * 86400

        def _delete(conn: Any) -> int:
            cur = conn.execute(
                "DELETE FROM tracks WHERE last_seen < ? "
                "AND id NOT IN (SELECT track_id FROM likes) AND id NOT IN (SELECT track_id FROM plays)",
                (cutoff,),
            )
            conn.execute("DELETE FROM artists WHERE last_seen < ?", (cutoff,))
            return cur.rowcount

        return await self.db.write(_delete)


def _loads(raw: str | None) -> dict[str, Any]:
    try:
        value = json.loads(raw or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}
