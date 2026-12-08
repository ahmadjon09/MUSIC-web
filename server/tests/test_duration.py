"""Duration is measured, never guessed and never lost.

A listing that stops printing a length must not erase one the directory already
knows; a track whose file exists reports the file's own length; and a detail
page fills in a duration the catalogue never had instead of showing 0:00.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
from typing import Any

import pytest

os.environ.setdefault("SESSION_SECRET", "duration-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.db import Database  # noqa: E402
from src.services.audio import probe_duration_ms  # noqa: E402
from src.services.catalog.catalog import Catalog  # noqa: E402
from src.services.catalog.directory import DirTrack, TrackDirectory  # noqa: E402
from src.services.catalog.parser import Row  # noqa: E402
from src.services.catalog.shape import primary_track  # noqa: E402

from .fakes import FakeDiscoveryClient, FakePrimary  # noqa: E402

SETTINGS = Settings(session_secret="duration-test-secret", environment="test")


def row(duration: int = 0, key: str = "/song/rayhon-sevgi-1/") -> Row:
    return Row(
        key=key,
        title="Sevgi",
        artist="Rayhon",
        mp3_url="https://media.example.test/f/1/sevgi.mp3",
        duration_s=duration,
        page_path=key,
    )


def make_catalog() -> tuple[Catalog, TrackDirectory]:
    directory = TrackDirectory(Database(":memory:"))
    catalog = Catalog(
        SETTINGS,
        discovery=FakeDiscoveryClient(),  # type: ignore[arg-type]
        primary=FakePrimary(),  # type: ignore[arg-type]
        directory=directory,
    )
    return catalog, directory


class StubAudio:
    """The audio cache's slice the catalogue reads: one measured duration."""

    def __init__(self, duration_ms: int) -> None:
        self.duration_ms = duration_ms

    async def measured_duration(self, track_id: str) -> int:
        return self.duration_ms


class TestDirectory:
    async def test_a_reparse_without_a_duration_keeps_the_known_one(self) -> None:
        db = Database(":memory:")
        directory = TrackDirectory(db)
        _payload, entry, _artist = primary_track(row(duration=185))
        await directory.put([entry], [])

        _blank_payload, blank, _blank_artist = primary_track(row(duration=0))
        await directory.put([blank], [])

        stored = await directory.track(entry.id)
        assert stored is not None and stored.duration_ms == 185_000
        rows = await db.read(
            lambda c: c.execute("SELECT duration_ms FROM tracks WHERE id = ?", (entry.id,)).fetchall()
        )
        assert rows[0]["duration_ms"] == 185_000

    async def test_set_track_duration_fills_in_and_never_downgrades(self) -> None:
        directory = TrackDirectory(Database(":memory:"))
        await directory.put(
            [DirTrack(id="p" + "a" * 16, source="p", title="T", artist="A", duration_ms=0)],
            [],
        )
        track_id = "p" + "a" * 16
        await directory.set_track_duration(track_id, 207_000)
        await directory.set_track_duration(track_id, 0)
        await directory.set_track_duration(track_id, 99_000)
        stored = await directory.track(track_id)
        assert stored is not None and stored.duration_ms == 207_000


class TestPublish:
    async def test_rows_without_a_duration_inherit_the_known_one(self) -> None:
        catalog, directory = make_catalog()
        _payload, entry, _artist = primary_track(row(duration=185))
        await directory.put([entry], [])

        [published] = await catalog.publish_rows([row(duration=0)])
        assert published["duration_ms"] == 185_000

    async def test_a_track_nobody_has_measured_stays_zero_here(self) -> None:
        catalog, _directory = make_catalog()
        [published] = await catalog.publish_rows([row(duration=0)])
        assert published["duration_ms"] == 0
        assert published["playable"] is True

    async def test_discovery_tracks_inherit_too(self) -> None:
        catalog, directory = make_catalog()
        track_id = "7001"
        await directory.put(
            [DirTrack(id=track_id, source="d", title="T", artist="A", duration_ms=143_000)],
            [],
        )
        [published] = await catalog.publish_discovery_tracks(
            [{"id": track_id, "title": "T", "artist": {"username": "A"}, "duration_ms": 0, "playable": True}]
        )
        assert published["duration_ms"] == 143_000


class TestBackfill:
    async def test_detail_page_takes_the_duration_measured_from_the_file(self) -> None:
        catalog, directory = make_catalog()
        _payload, entry, _artist = primary_track(row(duration=0))
        await directory.put([entry], [])
        catalog.audio = StubAudio(207_000)

        track = await catalog.get_track(entry.id)
        assert track["duration_ms"] == 207_000
        stored = await directory.track(entry.id)
        assert stored is not None and stored.duration_ms == 207_000

    async def test_bulk_lookup_backfills_a_library_row(self) -> None:
        catalog, directory = make_catalog()
        _payload, entry, _artist = primary_track(row(duration=0))
        await directory.put([entry], [])
        catalog.audio = StubAudio(96_000)

        [track] = await catalog.get_tracks([entry.id])
        assert track["duration_ms"] == 96_000

    async def test_no_audio_cache_means_no_invented_number(self) -> None:
        catalog, directory = make_catalog()
        _payload, entry, _artist = primary_track(row(duration=0))
        await directory.put([entry], [])

        track = await catalog.get_track(entry.id)
        assert track["duration_ms"] == 0


class TestProbe:
    def test_non_audio_reads_as_unknown(self, tmp_path: Any) -> None:
        path = tmp_path / "note.txt"
        path.write_text("definitely not audio")
        assert probe_duration_ms(str(path)) == 0

    @pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg builds the sample file")
    def test_a_real_mp3_reports_its_own_length(self, tmp_path: Any) -> None:
        path = tmp_path / "sample.mp3"
        subprocess.run(
            [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-c:a", "libmp3lame", "-qscale:a", "9", str(path),
            ],
            check=True,
            capture_output=True,
        )
        duration = probe_duration_ms(str(path))
        assert 1_500 <= duration <= 2_500


class TestRoute:
    def test_track_detail_returns_the_measured_duration(self, stack: Any) -> None:
        """End to end: a primary track the listing never timed shows its real length."""
        catalog = stack.services.catalog
        directory = stack.services.directory
        assert catalog is not None and directory is not None
        _payload, entry, _artist = primary_track(row(duration=0))
        asyncio.run(directory.put([entry], []))
        catalog.audio = StubAudio(207_000)
        try:
            response = stack.client.get(f"/api/v1/tracks/{entry.id}", headers=stack.headers)
            assert response.status_code == 200, response.text
            assert response.json()["track"]["duration_ms"] == 207_000
        finally:
            catalog.audio = None
