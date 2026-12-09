"""The streamer's contract: signed links, Range, the cache, the proxy.

The end-to-end tests run the real FastAPI app over ASGI against a fake origin
(httpx.MockTransport), so the routes, the verification, the background fill and
the cache-hit path are exercised the way a browser's <audio> element drives them.
"""

from __future__ import annotations

import asyncio
import os
import time
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

os.environ.setdefault("SESSION_SECRET", "streamer-test-secret")

from app import create_app  # noqa: E402
from config import Settings  # noqa: E402
from streaming import (  # noqa: E402
    Cache,
    LinkError,
    Streamer,
    Unsatisfiable,
    parse_range,
    signature,
    verify_link,
)

SECRET = "streamer-test-secret"
TRACK = "p0123456789abcdef"
AUDIO = bytes(range(256)) * 8  # 2048 bytes of recognisable filler


# --------------------------------------------------------------------------- #
# signed links
# --------------------------------------------------------------------------- #
def test_signature_is_the_scheme_the_api_signs() -> None:
    # Same inputs, same digest `server/src/core/security.py` produces.
    assert signature("secret", TRACK, "sid1", 1_700_000_000) == (
        "VvJ2EA100ivM5abputvnUY9fYXwhdrjthNSnjF5K804"
    )
    sig = signature("secret", TRACK, "sid1", 1_700_000_000)
    assert "=" not in sig and len(sig) == 43  # 32 bytes, base64url unpadded


def test_verify_accepts_a_valid_link() -> None:
    exp = int(time.time()) + 600
    sig = signature(SECRET, TRACK, "sid1", exp)
    verify_link(SECRET, TRACK, "sid1", str(exp), sig)  # no raise


def test_verify_rejects_expired_tampered_and_malformed() -> None:
    exp = int(time.time()) + 600
    sig = signature(SECRET, TRACK, "sid1", exp)
    with pytest.raises(LinkError, match="expired"):
        verify_link(SECRET, TRACK, "sid1", str(exp - 1200), sig)  # signed, then aged out
    with pytest.raises(LinkError, match="mismatch"):
        verify_link(SECRET, TRACK, "sid2", str(exp), sig)
    with pytest.raises(LinkError, match="malformed"):
        verify_link(SECRET, TRACK, "sid1", "soon", sig)


# --------------------------------------------------------------------------- #
# Range
# --------------------------------------------------------------------------- #
def test_no_header_means_the_whole_file() -> None:
    assert parse_range(None, 1024) is None


def test_window_open_ended_and_suffix() -> None:
    assert parse_range("bytes=0-1023", 1024) == (0, 1023)
    assert parse_range("bytes=100-", 1024) == (100, 1023)
    assert parse_range("bytes=-24", 1024) == (1000, 1023)
    # An end past the file clamps to the last byte.
    assert parse_range("bytes=1020-99999", 1024) == (1020, 1023)


def test_unsatisfiable_and_malformed_are_refused() -> None:
    for header in (
        "bytes=999999-",
        "bytes=10-5",
        "bytes=-0",
        "bytes=0-1,4-5",
        "items=0-10",
        "bytes=abc-",
        "bytes=1_0-",
    ):
        with pytest.raises(Unsatisfiable):
            parse_range(header, 1024)
    with pytest.raises(Unsatisfiable):
        parse_range("bytes=0-10", 0)


# --------------------------------------------------------------------------- #
# the byte cache
# --------------------------------------------------------------------------- #
def test_only_issued_id_shapes_reach_the_filesystem(tmp_path: Path) -> None:
    cache = Cache(tmp_path, max_bytes=1000, ttl_seconds=60)
    assert cache.path_for(TRACK) == tmp_path / f"{TRACK}.mp3"
    assert cache.path_for("12345") is not None
    for bad in ("../../etc/passwd", "a/b", "", "x" * 65, "ab-cd", "a.b"):
        assert cache.path_for(bad) is None, bad


def test_size_commit_touch_and_stats(tmp_path: Path) -> None:
    cache = Cache(tmp_path, max_bytes=10_000, ttl_seconds=60)
    final = cache.path_for(TRACK)
    tmp = cache.tmp_for(TRACK)
    assert final is not None and tmp is not None

    assert Cache.size_of(final) is None  # nothing there yet
    tmp.write_bytes(b"0123456789")
    Cache.commit(tmp, final)
    assert not tmp.exists()
    assert Cache.size_of(final) == 10
    assert cache.stats() == (1, 10)

    (tmp_path / "stray.part").write_bytes(b"x")
    (tmp_path / "stray.part").touch()
    assert cache.trim() == 0  # fresh partial: left alone


def test_trim_drops_old_files_and_holds_the_size_ceiling(tmp_path: Path) -> None:
    cache = Cache(tmp_path, max_bytes=100, ttl_seconds=60)
    old = tmp_path / "old.mp3"
    old.write_bytes(b"x" * 50)
    Cache.touch(old)
    os.utime(old, (time.time() - 120, time.time() - 120))
    stale_part = tmp_path / "stale.part"
    stale_part.write_bytes(b"y" * 10)
    os.utime(stale_part, (time.time() - 7200, time.time() - 7200))

    fresh = tmp_path / "fresh.mp3"
    fresh.write_bytes(b"z" * 80)

    freed = cache.trim()
    assert not old.exists() and not stale_part.exists()  # TTL and dead partial
    assert fresh.exists()
    assert freed == 60

    # Over the ceiling: the oldest survivor leaves first.
    older = tmp_path / "older.mp3"
    older.write_bytes(b"q" * 80)
    os.utime(older, (time.time() - 500, time.time() - 500))
    os.utime(fresh, (time.time() - 10, time.time() - 10))
    cache.trim()
    assert not older.exists() and fresh.exists()


# --------------------------------------------------------------------------- #
# the app over ASGI
# --------------------------------------------------------------------------- #
def origin_handler(request: httpx.Request) -> httpx.Response:
    """A minimal origin: honours one Range against AUDIO, like the API does."""
    rng = request.headers.get("range", "")
    start = 0
    end = len(AUDIO) - 1
    partial = False
    if rng:
        spec = rng.removeprefix("bytes=")
        start_raw, _, end_raw = spec.partition("-")
        if start_raw:
            start = int(start_raw)
        if end_raw:
            end = min(int(end_raw), len(AUDIO) - 1)
        partial = True
        if start >= len(AUDIO) or start > end:
            return httpx.Response(
                416, headers={"content-range": f"bytes */{len(AUDIO)}"}
            )
    body = AUDIO[start : end + 1]
    headers = {
        "content-type": "audio/mpeg",
        "accept-ranges": "bytes",
        "content-length": str(len(body)),
        "cache-control": "public, max-age=3600",
    }
    if partial:
        headers["content-range"] = f"bytes {start}-{end}/{len(AUDIO)}"
        return httpx.Response(206, headers=headers, content=body)
    return httpx.Response(200, headers=headers, content=body)


def make_settings(tmp_path: Path) -> Settings:
    return Settings(
        port=7860,
        session_secret=SECRET,
        origin_base="http://origin.test",
        cache_dir=tmp_path / "cache",
    )


def build(
    tmp_path: Path, handler: Callable[[httpx.Request], httpx.Response] = origin_handler
) -> tuple[FastAPI, Streamer]:
    settings = make_settings(tmp_path)
    origin = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    streamer = Streamer(settings, client=origin)
    return create_app(settings, streamer=streamer), streamer


def ask(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


def ticket(exp: int | None = None, *, sid: str = "sid1", track: str = TRACK) -> str:
    exp = exp if exp is not None else int(time.time()) + 600
    return f"s={sid}&exp={exp}&sig={signature(SECRET, track, sid, exp)}"


async def drain(streamer: Streamer) -> None:
    while streamer.fill_tasks:
        await asyncio.gather(*list(streamer.fill_tasks))


async def test_healthz_reports_the_cache(tmp_path: Path) -> None:
    app, _ = build(tmp_path)
    async with ask(app) as client:
        response = await client.get("/healthz")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["cache"] == {"tracks": 0, "bytes": 0, "max_bytes": 2_000_000_000}


async def test_the_status_page_is_served_at_the_root(tmp_path: Path) -> None:
    app, _ = build(tmp_path)
    async with ask(app) as client:
        response = await client.get("/")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]


async def test_an_unissued_id_never_reaches_the_origin(tmp_path: Path) -> None:
    def seen(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        raise AssertionError("the origin was contacted")

    app, _ = build(tmp_path, handler=seen)
    async with ask(app) as client:
        for bad in ("x" * 65, "ab-cd", "a%2Fb"):
            response = await client.get(f"/stream/{bad}?{ticket()}")
            assert response.status_code == 404, bad
        # An unissued id is refused before the link is even looked at.
        response = await client.get("/stream/ab-cd")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


async def test_bad_links_are_refused_with_the_api_messages(tmp_path: Path) -> None:
    app, _ = build(tmp_path)
    async with ask(app) as client:
        missing = await client.get(f"/stream/{TRACK}")
        assert (missing.status_code, missing.json()["error"]) == (
            403,
            {"code": "stream_link_invalid", "message": "Stream link is malformed."},
        )

        tampered = await client.get(
            f"/stream/{TRACK}?s=sid1&exp={int(time.time()) + 600}&sig={'a' * 43}"
        )
        assert (tampered.status_code, tampered.json()["error"]["message"]) == (
            403,
            "Stream link signature mismatch.",
        )

        expired = await client.get(f"/stream/{TRACK}?{ticket(exp=int(time.time()) - 1)}")
        assert (expired.status_code, expired.json()["error"]["message"]) == (
            403,
            "Stream link expired. Re-request the track.",
        )


async def test_a_miss_proxies_then_the_cache_answers(tmp_path: Path) -> None:
    app, streamer = build(tmp_path)
    async with ask(app) as client:
        first = await client.get(
            f"/stream/{TRACK}?{ticket()}", headers={"range": "bytes=0-99"}
        )
        assert first.status_code == 206
        assert first.headers["x-streamer"] == "miss"
        assert first.headers["content-range"] == f"bytes 0-99/{len(AUDIO)}"
        assert first.content == AUDIO[:100]

        await drain(streamer)
        cached = tmp_path / "cache" / f"{TRACK}.mp3"
        assert cached.exists() and cached.stat().st_size == len(AUDIO)

        second = await client.get(
            f"/stream/{TRACK}?{ticket()}", headers={"range": "bytes=0-99"}
        )
        assert second.headers["x-streamer"] == "hit"
        assert second.content == AUDIO[:100]

        health = (await client.get("/healthz")).json()
        assert health["cache"]["tracks"] == 1
        assert health["cache"]["bytes"] == len(AUDIO)


async def test_a_cached_file_answers_ranges_itself(tmp_path: Path) -> None:
    app, streamer = build(tmp_path)
    (tmp_path / "cache" / f"{TRACK}.mp3").write_bytes(AUDIO)

    async with ask(app) as client:
        middle = await client.get(
            f"/stream/{TRACK}?{ticket()}", headers={"range": "bytes=1000-1999"}
        )
        assert middle.status_code == 206
        assert middle.headers["x-streamer"] == "hit"
        assert middle.headers["content-range"] == f"bytes 1000-1999/{len(AUDIO)}"
        assert middle.content == AUDIO[1000:2000]

        whole = await client.get(f"/stream/{TRACK}?{ticket()}")
        assert whole.status_code == 200
        assert whole.headers["content-length"] == str(len(AUDIO))
        assert whole.content == AUDIO

        outside = await client.get(
            f"/stream/{TRACK}?{ticket()}", headers={"range": f"bytes={len(AUDIO)}-"}
        )
        assert outside.status_code == 416
        assert outside.headers["content-range"] == f"bytes */{len(AUDIO)}"


async def test_a_dead_origin_is_a_502_not_a_hang(tmp_path: Path) -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    app, streamer = build(tmp_path, handler=down)
    async with ask(app) as client:
        response = await client.get(f"/stream/{TRACK}?{ticket()}")
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "upstream_error"
    await drain(streamer)
    assert not (tmp_path / "cache" / f"{TRACK}.mp3").exists()
    assert not list((tmp_path / "cache").glob("*.part"))


def test_settings_refuse_to_start_without_the_shared_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("SESSION_SECRET", raising=False)
    with pytest.raises(SystemExit, match="SESSION_SECRET is not set"):
        Settings.from_env()
