"""Direct audio downloads: the path primary-source tracks take into the cache.

The contract that matters: ``ensure_direct`` gives a *verdict* early (valid audio is
flowing, or it raises) so the caller can refresh the address or switch source before
the listener has been promised anything; and a failed download never leaves a
half-file behind to be served.
"""

from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Callable

import httpx
import pytest

os.environ.setdefault("SESSION_SECRET", "audio-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.errors import UpstreamError  # noqa: E402
from src.services import audio as audio_module  # noqa: E402
from src.services.audio import AudioCache, looks_like_mp3  # noqa: E402

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * 413  # one MPEG-1 layer III frame header + padding
MP3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + FRAME * 60  # ~25 KB


@pytest.fixture
def cache(tmp_path: Any) -> AudioCache:
    settings = Settings(
        session_secret="audio-test-secret",
        audio_cache_dir=str(tmp_path / "audio"),
        max_concurrent_downloads=2,
    )
    return AudioCache(settings)


def opener(handler: Callable[[httpx.Request], httpx.Response], calls: list[int] | None = None) -> Callable[[int], Any]:
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

    @asynccontextmanager
    async def open_stream(start: int = 0) -> AsyncIterator[httpx.Response]:
        if calls is not None:
            calls.append(start)
        async with client.stream("GET", "http://media.example.test/x.mp3") as response:
            yield response

    return open_stream


def ok(body: bytes = MP3, **headers: str) -> Callable[[httpx.Request], httpx.Response]:
    merged = {"content-type": "audio/mpeg", **headers}
    return lambda _request: httpx.Response(200, content=body, headers=merged)


async def read_all(cache: AudioCache, track_id: str) -> bytes:
    return b"".join([chunk async for chunk in cache.stream_range(track_id, 0, None)])


class TestSignatures:
    def test_looks_like_mp3(self) -> None:
        assert looks_like_mp3(b"ID3\x04\x00" + b"\x00" * 50)
        assert looks_like_mp3(b"\x00\x00" + FRAME)  # frame sync after a little padding
        assert not looks_like_mp3(b"<!doctype html><html>")
        assert not looks_like_mp3(b"\x89PNG\r\n\x1a\n" + b"\x00" * 50)
        assert not looks_like_mp3(b"")


class TestEnsureDirect:
    async def test_downloads_into_the_cache_and_serves_ranges(self, cache: AudioCache) -> None:
        entry = await cache.ensure_direct("p0000000000000001", opener(ok()), duration_ms=190_000)
        assert entry.kind == "direct"
        assert await cache.wait_ready("p0000000000000001", timeout=5)
        assert entry.state == "ready" and entry.total_bytes == len(MP3)
        assert os.path.exists(entry.final_path) and not os.path.exists(entry.part_path)
        assert await read_all(cache, "p0000000000000001") == MP3
        ranged = b"".join([c async for c in cache.stream_range("p0000000000000001", 100, 199)])
        assert ranged == MP3[100:200]
        assert cache.is_cached("p0000000000000001")

    async def test_cached_track_is_not_downloaded_twice(self, cache: AudioCache) -> None:
        calls: list[int] = []
        await cache.ensure_direct("p0000000000000002", opener(ok(), calls))
        await cache.wait_ready("p0000000000000002", timeout=5)
        await cache.ensure_direct("p0000000000000002", opener(ok(), calls))
        assert len(calls) == 1

    async def test_concurrent_requests_share_one_download(self, cache: AudioCache) -> None:
        calls: list[int] = []

        async def slow(_request: httpx.Request) -> httpx.Response:
            await asyncio.sleep(0.05)
            return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg"})

        open_stream = opener(slow, calls)  # type: ignore[arg-type]
        entries = await asyncio.gather(*(cache.ensure_direct("p0000000000000003", open_stream) for _ in range(5)))
        assert len({id(e) for e in entries}) == 1
        assert len(calls) == 1

    @pytest.mark.parametrize(
        ("name", "response"),
        [
            ("forbidden", httpx.Response(403, text="no")),
            ("gone", httpx.Response(404, text="gone")),
            ("server error", httpx.Response(500, text="oops")),
            ("html page", httpx.Response(200, content=b"<html>blocked</html>" * 400, headers={"content-type": "text/html"})),
            ("html as audio", httpx.Response(200, content=b"<html>blocked</html>" * 400, headers={"content-type": "audio/mpeg"})),
            ("not an mp3", httpx.Response(200, content=b"\x89PNG\r\n\x1a\n" + b"\x00" * 6000, headers={"content-type": "audio/mpeg"})),
            ("too large", httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg", "content-length": str(10**10)})),
            ("cut short", httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg", "content-length": str(len(MP3) * 3)})),
            ("tiny", httpx.Response(200, content=b"ID3\x03" + b"\x00" * 100, headers={"content-type": "audio/mpeg"})),
        ],
    )
    async def test_bad_sources_fail_with_a_clean_error_and_leave_nothing(
        self, cache: AudioCache, name: str, response: httpx.Response
    ) -> None:
        track_id = "p00000000000000ff"
        try:
            entry = await cache.ensure_direct(track_id, opener(lambda _r: response))
        except UpstreamError:
            pass  # an early verdict: the caller can refresh the address or switch source
        else:
            # A failure after the first bytes arrived is reported through the entry.
            assert entry.task is not None
            await asyncio.wait_for(entry.task, 3)
            assert entry.state == "error", f"{name}: a bad source must not end as a ready file"
        assert cache.peek(track_id) is None, name  # forgotten, so a retry starts clean
        assert not os.path.exists(os.path.join(cache.root, f"{track_id}.mp3")), name
        assert not os.path.exists(os.path.join(cache.root, f"{track_id}.part")), name

    async def test_failed_entry_is_forgotten_so_a_retry_can_succeed(self, cache: AudioCache) -> None:
        track_id = "p0000000000000010"
        with pytest.raises(UpstreamError):
            await cache.ensure_direct(track_id, opener(lambda _r: httpx.Response(403, text="no")))
        assert cache.peek(track_id) is None
        entry = await cache.ensure_direct(track_id, opener(ok()))
        assert await cache.wait_ready(track_id, timeout=5)
        assert entry.state == "ready"

    async def test_unresponsive_source_gives_up_quickly(self, cache: AudioCache, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(audio_module, "DIRECT_START_TIMEOUT", 0.2)

        async def hang(_request: httpx.Request) -> httpx.Response:
            await asyncio.sleep(5)
            return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg"})

        started = asyncio.get_running_loop().time()
        with pytest.raises(UpstreamError):
            await cache.ensure_direct("p0000000000000011", opener(hang))  # type: ignore[arg-type]
        assert asyncio.get_running_loop().time() - started < 2
        await cache.shutdown()

    async def test_size_is_known_from_the_start_when_the_source_declares_it(self, cache: AudioCache) -> None:
        gate = asyncio.Event()

        async def trickle(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg", "content-length": str(len(MP3))})

        entry = await cache.ensure_direct("p0000000000000012", opener(trickle))  # type: ignore[arg-type]
        gate.set()
        assert entry.total_bytes == len(MP3)  # exact lengths for Range while it is still arriving


# --------------------------------------------------------------------------- #
# a download that finishes while someone is listening to its first bytes
# --------------------------------------------------------------------------- #
class TestFinishingUnderAReader:
    """The first play of a track nobody has heard yet is the common case, and it is the one
    where the download can finish in the middle of the first read. The route fixes the
    response's Content-Length from the size it saw; a body that ends short breaks the
    connection and the browser's player waits on it forever."""

    def _entry(self, cache: AudioCache, track_id: str, body: bytes = MP3) -> audio_module.AudioEntry:
        part, final = cache._paths(track_id)
        with open(part, "wb") as handle:
            handle.write(body)
        entry = audio_module.AudioEntry(track_id=track_id, part_path=part, final_path=final, state="transcoding", kind="direct")
        cache._entries[(track_id, audio_module.QUALITY_LOW)] = entry
        return entry

    @staticmethod
    def _finish(entry: audio_module.AudioEntry, size: int) -> None:
        """What `_run_download` does at the end: rename, then the size, then the state."""
        os.replace(entry.part_path, entry.final_path)
        entry.total_bytes = size
        entry.state = "ready"

    async def test_a_download_finishing_during_the_first_read_still_delivers_every_promised_byte(
        self, cache: AudioCache, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        entry = self._entry(cache, "race1")
        promised = entry.current_size()  # what the route puts in Content-Length
        real = audio_module._read_at
        reads: list[str] = []

        def racing(path: str, offset: int, length: int) -> bytes:
            reads.append(path)
            if len(reads) == 1:
                self._finish(entry, promised)  # the download completes under this very read…
                return b""  # …and a read of the vanished .part file comes back empty
            return real(path, offset, length)

        monkeypatch.setattr(audio_module, "_read_at", racing)
        body = b"".join([chunk async for chunk in cache.stream_range("race1", 0, promised - 1)])
        assert body == MP3, "the body must be as long as the Content-Length that was promised"
        assert reads[0].endswith(".part") and reads[-1].endswith(".mp3"), "it looked again, at the new name"

    async def test_an_open_ended_window_is_not_cut_short_either(self, cache: AudioCache, monkeypatch: pytest.MonkeyPatch) -> None:
        entry = self._entry(cache, "race2")
        real = audio_module._read_at
        first = True

        def racing(path: str, offset: int, length: int) -> bytes:
            nonlocal first
            if first:
                first = False
                self._finish(entry, len(MP3))
                return b""
            return real(path, offset, length)

        monkeypatch.setattr(audio_module, "_read_at", racing)
        assert b"".join([chunk async for chunk in cache.stream_range("race2", 0, None)]) == MP3

    def test_between_the_rename_and_ready_the_entry_still_knows_its_size_and_where_the_bytes_are(self, cache: AudioCache) -> None:
        entry = self._entry(cache, "gap")
        os.replace(entry.part_path, entry.final_path)  # renamed, not yet marked ready
        assert entry.state == "transcoding"
        assert entry.current_size() == len(MP3), "not 0: a 0 here makes a stream look finished, or a request look overloaded"
        assert entry.read_path == entry.final_path

    def test_while_the_download_is_still_running_nothing_changes(self, cache: AudioCache) -> None:
        entry = self._entry(cache, "running")
        assert entry.read_path == entry.part_path and entry.current_size() == len(MP3)

    async def test_a_file_that_truly_cannot_be_read_ends_the_stream_instead_of_spinning(
        self, cache: AudioCache, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        entry = self._entry(cache, "broken")
        self._finish(entry, len(MP3))
        monkeypatch.setattr(audio_module, "_read_at", lambda *_args: b"")
        monkeypatch.setattr(audio_module, "FRONTIER_POLL", 0.0005)
        started = asyncio.get_running_loop().time()
        body = b"".join([chunk async for chunk in cache.stream_range("broken", 0, None)])
        assert body == b"" and asyncio.get_running_loop().time() - started < 3
