"""Two playback rungs, and the download that hands the file over whole.

What this pins: a listener who asks for high quality never waits for the encode
(the low copy plays now, the high copy is used once it exists), the rungs live in
their own files, eviction still ranks per track, and a download is the whole file
under a name a person can read.
"""

from __future__ import annotations

from src.core.config import Settings
from src.services.audio import QUALITY_HIGH, QUALITY_LOW, AudioCache

# Seed a real catalogue into the shared fake stack (same helper the flow tests use).
from .test_routes_flow import seed_catalogue  # noqa: E402


def make_cache(tmp_path, **overrides) -> AudioCache:
    return AudioCache(Settings(audio_cache_dir=str(tmp_path / "audio"), **overrides))


def ready_file(cache: AudioCache, track_id: str, quality: str, body: bytes = b"ID3" + b"\0" * 5000) -> str:
    part, final = cache._paths(track_id, quality)
    with open(final, "wb") as handle:
        handle.write(body)
    cache.stat(track_id, quality)  # adopt it
    return final


class TestRungs:
    def test_the_two_rungs_are_separate_files(self, tmp_path) -> None:
        cache = make_cache(tmp_path)
        low_part, low_final = cache._paths("p0000000000000001")
        high_part, high_final = cache._paths("p0000000000000001", QUALITY_HIGH)
        assert low_final.endswith("p0000000000000001.mp3")
        assert high_final.endswith("p0000000000000001.hi.mp3")
        assert low_final != high_final and low_part != high_part

    def test_high_is_ready_only_once_its_file_exists(self, tmp_path) -> None:
        cache = make_cache(tmp_path)
        ready_file(cache, "t1", QUALITY_LOW)
        assert cache.is_cached("t1", QUALITY_LOW)
        assert not cache.is_cached("t1", QUALITY_HIGH)

    def test_asking_for_high_that_is_missing_serves_the_low_copy(self, tmp_path) -> None:
        """A slow connection must hear the song, not wait for a second encode."""
        cache = make_cache(tmp_path)
        low = ready_file(cache, "t2", QUALITY_LOW)
        best = cache.best_ready("t2", QUALITY_HIGH)
        assert best is not None and best.quality == QUALITY_LOW and best.final_path == low

    def test_once_high_exists_it_is_what_high_gets(self, tmp_path) -> None:
        cache = make_cache(tmp_path)
        ready_file(cache, "t3", QUALITY_LOW)
        high = ready_file(cache, "t3", QUALITY_HIGH, b"ID3" + b"\1" * 9000)
        best = cache.best_ready("t3", QUALITY_HIGH)
        assert best is not None and best.quality == QUALITY_HIGH and best.final_path == high

    def test_a_restart_adopts_both_rungs(self, tmp_path) -> None:
        cache = make_cache(tmp_path)
        ready_file(cache, "t4", QUALITY_LOW)
        ready_file(cache, "t4", QUALITY_HIGH, b"ID3" + b"\2" * 8000)
        fresh = make_cache(tmp_path)
        assert fresh.is_cached("t4", QUALITY_LOW)
        assert fresh.is_cached("t4", QUALITY_HIGH)
        assert fresh.stat("t4", QUALITY_HIGH).total_bytes == 8003

    def test_ranges_are_read_from_the_rung_asked_for(self, tmp_path) -> None:
        cache = make_cache(tmp_path)
        ready_file(cache, "t5", QUALITY_LOW, b"L" * 4096)
        high_body = b"H" * 8192
        ready_file(cache, "t5", QUALITY_HIGH, high_body)

        async def read(quality: str) -> bytes:
            return b"".join([chunk async for chunk in cache.stream_range("t5", 0, None, quality)])

        import asyncio

        assert asyncio.run(read(QUALITY_LOW)) == b"L" * 4096
        assert asyncio.run(read(QUALITY_HIGH)) == high_body

    def test_eviction_ranks_by_track_and_takes_both_rungs(self, tmp_path) -> None:
        """The high copy rides on the low one's play count instead of being evicted first."""
        cache = make_cache(tmp_path)
        ready_file(cache, "popular", QUALITY_LOW)
        ready_file(cache, "popular", QUALITY_HIGH, b"ID3" + b"\3" * 9000)
        for _ in range(5):
            cache.usage.record_play("popular")
        cache._trim_sync()
        assert cache.is_cached("popular", QUALITY_LOW)
        assert cache.is_cached("popular", QUALITY_HIGH)

    def test_bitrates_follow_the_rung_unless_one_is_configured(self, tmp_path) -> None:
        cache = make_cache(tmp_path, audio_bitrate="auto", audio_bitrate_low="96k", audio_bitrate_high="192k")
        assert cache._bitrate(QUALITY_LOW) == "96k"
        assert cache._bitrate(QUALITY_HIGH) == "192k"
        fixed = make_cache(tmp_path, audio_bitrate="128k")
        assert fixed._bitrate(QUALITY_LOW) == "128k" == fixed._bitrate(QUALITY_HIGH)


class TestResolveAndDownload:
    """The routes on the shared fake stack (``conftest.stack``)."""

    @staticmethod
    def _first_track(stack) -> str:
        seed_catalogue(stack)
        items = stack.client.get("/api/v1/search?q=Rayhon&limit=3", headers=stack.headers).json()["items"]
        return items[0]["id"]

    def test_resolve_names_the_low_rung_and_carries_a_download_link(self, stack) -> None:
        track = self._first_track(stack)
        body = stack.client.get(f"/api/v1/resolve/{track}", headers=stack.headers).json()
        assert "q=low" in body["stream_url"]
        assert body["quality"] == "low" and body["quality_ready"] is True
        assert body["download_url"].startswith(f"/api/v1/download/{track}?")
        assert "sig=" in body["download_url"]

    def test_asking_for_high_before_it_exists_still_answers_at_once(self, stack) -> None:
        track = self._first_track(stack)
        body = stack.client.get(f"/api/v1/resolve/{track}?quality=high", headers=stack.headers).json()
        assert body["stream_url"].endswith("q=low")
        assert body["quality"] == "low"
        assert body["quality_ready"] is False
        assert stack.high_jobs == [track], "the encode is started, not waited for"

    def test_the_quality_header_is_how_auto_learns(self, stack) -> None:
        track = self._first_track(stack)
        headers = {**stack.headers, "X-Auralis-Quality": "high"}
        body = stack.client.get(f"/api/v1/resolve/{track}", headers=headers).json()
        assert body["quality"] == "low" and body["quality_ready"] is False
        assert stack.high_jobs == [track]

    def test_auto_without_a_header_is_the_low_rung_and_starts_nothing(self, stack) -> None:
        track = self._first_track(stack)
        body = stack.client.get(f"/api/v1/resolve/{track}", headers=stack.headers).json()
        assert body["quality"] == "low" and body["quality_ready"] is True
        assert not stack.high_jobs

    def test_the_download_link_is_a_signed_path_on_this_api(self, stack) -> None:
        from urllib.parse import urlsplit

        track = self._first_track(stack)
        body = stack.client.get(f"/api/v1/resolve/{track}?quality=high", headers=stack.headers).json()
        download = urlsplit(body["download_url"])
        assert download.path == f"/api/v1/download/{track}"
        assert "sig=" in download.query and "q=low" in download.query

    def test_download_filename_is_readable_and_ascii(self) -> None:
        from src.api.routes_media import _download_name

        name = _download_name("111", "high", {"artist": "Rayhon", "title": 'Sevgi / "live"'})
        assert name.startswith("Rayhon - Sevgi")
        assert "high" in name and name.endswith(".mp3")
        assert "/" not in name and '"' not in name
        assert _download_name("111", "low", {}) == "111 [low].mp3"


class TestPing:
    """/ping is the cheapest proof the API answers; the connection badge polls it."""

    @staticmethod
    def _stack_with_ping(stack):
        """The shared stack, with the ping router mounted on its app."""
        from src.api import routes_ping

        stack.app.include_router(routes_ping.router, prefix="/api/v1")
        return stack

    def test_ping_answers_and_is_never_cached(self, stack) -> None:
        stack = self._stack_with_ping(stack)
        response = stack.client.get("/api/v1/ping", headers=stack.headers)
        assert response.status_code == 200
        body = response.json()
        assert body["ok"] is True and isinstance(body["now"], int)
        assert response.headers["cache-control"] == "no-store"

    def test_head_ping_has_no_body(self, stack) -> None:
        stack = self._stack_with_ping(stack)
        response = stack.client.head("/api/v1/ping", headers=stack.headers)
        assert response.status_code == 200 and response.content == b""

    def test_ping_needs_no_session_and_no_token(self, stack) -> None:
        stack = self._stack_with_ping(stack)
        assert stack.client.get("/api/v1/ping").status_code == 200
