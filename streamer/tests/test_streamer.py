"""The streamer's contract, pinned.

Signature scheme (against a fixed cross-implementation vector), Range parsing,
the id whitelist, and the whole HTTP surface — all against an in-memory origin
fake, no network. ``app`` reads ``SESSION_SECRET`` at import, so the env is set
before it is imported, exactly like the API suite does.
"""

from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path
from typing import Any, Callable, Optional

import httpx
import pytest

os.environ.setdefault("SESSION_SECRET", "streamer-test-secret")

from app import (  # noqa: E402
    AppState,
    Cache,
    Config,
    LinkError,
    MALFORMED,
    MISMATCH,
    EXPIRED,
    RangeError,
    Retryable,
    app,
    fill,
    forward_query,
    parse_range,
    signature,
    verify,
)

SECRET = "streamer-test-secret"
ORIGIN = "http://origin.test"


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #
def make_state(
    tmp_path: Path,
    handler: Optional[Callable[[httpx.Request], httpx.Response]] = None,
    **overrides: object,
) -> AppState:
    fields: dict = dict(
        port=7860,
        session_secret=SECRET,
        origin_base=ORIGIN,
        cache_dir=tmp_path / "cache",
        cache_max_bytes=2_000_000_000,
        cache_ttl_seconds=7 * 86400,
        max_fill_bytes=90 * 1024 * 1024,
        fill_concurrency=4,
        connect_timeout_ms=5_000,
    )
    fields.update(overrides)
    cfg = Config(**fields)  # type: ignore[arg-type]
    transport = httpx.MockTransport(
        handler or (lambda request: httpx.Response(500))
    )
    return AppState(
        cfg=cfg,
        client=httpx.AsyncClient(transport=transport, base_url=ORIGIN),
        cache=Cache(cfg.cache_dir, cfg.cache_max_bytes, cfg.cache_ttl_seconds),
        fill_slots=asyncio.Semaphore(cfg.fill_concurrency),
    )


def origin_response(
    status: int, headers: dict[str, str], body: bytes
) -> httpx.Response:
    """A MockTransport response that streams like a real one (aiter_raw-able)."""

    async def stream() -> Any:
        yield body

    return httpx.Response(status, headers=headers, content=stream())


def signed(track_id: str, sid: str = "sid1", ttl: int = 300) -> tuple[str, str, str]:
    exp = str(int(time.time()) + ttl)
    return sid, exp, signature(SECRET, track_id, sid, int(exp))


def get(state: AppState, url: str, **kwargs: object) -> httpx.Response:
    """One ASGI round-trip in its own loop, draining the cache-fill tasks it started."""
    app.state.streamer = state

    async def go() -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.get(url, **kwargs)  # type: ignore[arg-type]
            for task in list(app.state.streamer.fill_tasks):
                await task
            return response

    return asyncio.run(go())


def run(coro: object) -> object:
    return asyncio.run(coro)  # type: ignore[arg-type]


# --------------------------------------------------------------------------- #
# auth — byte-for-byte the scheme the API signs with
# --------------------------------------------------------------------------- #
def test_signature_matches_the_cross_implementation_vector() -> None:
    # Same inputs and same digest that server/src/core/security.py:_sign and the
    # Rust reference (rust/streamer/src/auth.rs) produce.
    sig = signature("secret", "p0123456789abcdef", "sid1", 1_700_000_000)
    assert sig == "VvJ2EA100ivM5abputvnUY9fYXwhdrjthNSnjF5K804"
    assert len(sig) == 43  # 32 bytes, base64url without padding
    assert "=" not in sig


def test_verify_accepts_a_valid_link() -> None:
    sig = signature(SECRET, "p0123456789abcdef", "sid1", 1_700_000_000)
    verify(SECRET, "p0123456789abcdef", "sid1", "1700000000", sig, 1_699_999_999)


def test_verify_rejects_expired_tampered_and_malformed() -> None:
    sig = signature(SECRET, "p0123456789abcdef", "sid1", 1_700_000_000)
    with pytest.raises(LinkError) as expired:
        verify(SECRET, "p0123456789abcdef", "sid1", "1700000000", sig, 1_700_000_001)
    assert expired.value is EXPIRED
    assert expired.value.message == "Stream link expired. Re-request the track."

    with pytest.raises(LinkError) as mismatch:
        verify(SECRET, "p0123456789abcdef", "sid2", "1700000000", sig, 1_699_999_999)
    assert mismatch.value is MISMATCH
    assert mismatch.value.message == "Stream link signature mismatch."

    with pytest.raises(LinkError) as malformed:
        verify(SECRET, "p0123456789abcdef", "sid1", "soon", sig, 1_699_999_999)
    assert malformed.value is MALFORMED
    assert malformed.value.message == "Stream link is malformed."


# --------------------------------------------------------------------------- #
# range — one range only, same semantics as the API's parser
# --------------------------------------------------------------------------- #
def test_no_range_header_means_the_whole_file() -> None:
    assert parse_range(None, 1024) is None


def test_window_open_ended_suffix_and_clamp() -> None:
    assert parse_range("bytes=0-1023", 1024) == (0, 1023)
    assert parse_range("bytes=100-", 1024) == (100, 1023)
    assert parse_range("bytes=-24", 1024) == (1000, 1023)
    # An end past the file clamps to the last byte.
    assert parse_range("bytes=1020-99999", 1024) == (1020, 1023)


def test_unsatisfiable_and_malformed_ranges_are_refused() -> None:
    for header in (
        "bytes=999999-",
        "bytes=10-5",
        "bytes=-0",
        "bytes=0-1,4-5",
        "items=0-10",
        "bytes=abc-",
        "bytes=",
    ):
        with pytest.raises(RangeError):
            parse_range(header, 1024)


# --------------------------------------------------------------------------- #
# cache — issued id shapes only
# --------------------------------------------------------------------------- #
def test_only_issued_id_shapes_reach_the_filesystem(tmp_path: Path) -> None:
    cache = Cache(tmp_path, 1000, 60)
    assert cache.path_for("p0123456789abcdef") is not None
    assert cache.path_for("12345") is not None
    assert cache.path_for("../../etc/passwd") is None
    assert cache.path_for("a/b") is None
    assert cache.path_for("") is None
    assert cache.path_for("x" * 65) is None
    assert cache.path_for("dot.mp3") is None


def test_config_enforces_seven_day_cache_ttl_even_if_env_is_lower(tmp_path: Path, monkeypatch: Any) -> None:
    monkeypatch.setenv("STREAMER_CACHE_TTL_SECONDS", "3600")
    monkeypatch.setenv("STREAMER_CACHE_DIR", str(tmp_path / "week-cache"))
    assert Config.from_env().cache_ttl_seconds == 7 * 86400


def test_cache_stats_count_finished_files_only(tmp_path: Path) -> None:
    cache = Cache(tmp_path / "cache", 1000, 60)
    (cache.dir / "a.mp3").write_bytes(b"12345")
    (cache.dir / "b.part").write_bytes(b"1234567890")
    assert cache.stats() == (1, 5)


# --------------------------------------------------------------------------- #
# HTTP surface
# --------------------------------------------------------------------------- #
def test_healthz_reports_cache_stats(tmp_path: Path) -> None:
    state = make_state(tmp_path)
    (state.cache.dir / "a.mp3").write_bytes(b"12345")
    response = get(state, "/healthz")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["uptime_seconds"] >= 0
    assert body["stream_requests"] == body["cache_hits"] == body["cache_misses"] == 0
    assert body["cache"] == {
        "tracks": 1,
        "bytes": 5,
        "max_bytes": state.cfg.cache_max_bytes,
    }


def test_unknown_route_is_a_plain_404(tmp_path: Path) -> None:
    assert get(make_state(tmp_path), "/nope").status_code == 404


def test_an_id_that_was_never_issued_is_404_before_anything_else(tmp_path: Path) -> None:
    response = get(make_state(tmp_path), "/stream/not.anid?s=x&exp=1&sig=y")
    assert response.status_code == 404
    assert response.json() == {
        "error": {"code": "not_found", "message": "Track not found."}
    }


def test_missing_signature_parameters_are_malformed(tmp_path: Path) -> None:
    response = get(make_state(tmp_path), "/stream/p1?s=sid1")
    assert response.status_code == 403
    assert response.json() == {
        "error": {
            "code": "stream_link_invalid",
            "message": "Stream link is malformed.",
        }
    }


def test_expired_link_is_rejected(tmp_path: Path) -> None:
    sid, exp, sig = signed("p1", ttl=-10)
    response = get(make_state(tmp_path), f"/stream/p1?s={sid}&exp={exp}&sig={sig}")
    assert response.status_code == 403
    assert response.json()["error"]["message"] == (
        "Stream link expired. Re-request the track."
    )


def test_tampered_link_is_rejected(tmp_path: Path) -> None:
    sid, exp, sig = signed("p1")
    response = get(make_state(tmp_path), f"/stream/p1?s=other&exp={exp}&sig={sig}")
    assert response.status_code == 403
    assert response.json()["error"]["message"] == (
        "Stream link signature mismatch."
    )


def test_cache_hit_serves_the_file_whole(tmp_path: Path) -> None:
    state = make_state(tmp_path)
    (state.cache.dir / "p1.mp3").write_bytes(b"0123456789")
    sid, exp, sig = signed("p1")
    response = get(state, f"/stream/p1?s={sid}&exp={exp}&sig={sig}")
    assert response.status_code == 200
    assert response.content == b"0123456789"
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["content-length"] == "10"
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["cache-control"] == "public, max-age=3600"
    assert response.headers["x-streamer"] == "hit"
    assert "content-range" not in response.headers


def test_cache_hit_honours_a_single_range(tmp_path: Path) -> None:
    state = make_state(tmp_path)
    (state.cache.dir / "p1.mp3").write_bytes(b"0123456789")
    sid, exp, sig = signed("p1")
    response = get(
        state,
        f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
        headers={"Range": "bytes=2-5"},
    )
    assert response.status_code == 206
    assert response.content == b"2345"
    assert response.headers["content-range"] == "bytes 2-5/10"
    assert response.headers["content-length"] == "4"
    assert response.headers["x-streamer"] == "hit"


def test_cache_hit_refuses_an_unsatisfiable_range(tmp_path: Path) -> None:
    state = make_state(tmp_path)
    (state.cache.dir / "p1.mp3").write_bytes(b"0123456789")
    sid, exp, sig = signed("p1")
    response = get(
        state,
        f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
        headers={"Range": "bytes=0-1,4-5"},
    )
    assert response.status_code == 416
    assert response.headers["content-range"] == "bytes */10"
    assert response.headers["accept-ranges"] == "bytes"


def test_cache_miss_proxies_the_origin_and_fills_in_the_background(
    tmp_path: Path,
) -> None:
    calls: list[str] = []

    def origin(request: httpx.Request) -> httpx.Response:
        requested = request.headers.get("range", "")
        calls.append(requested)
        if requested == "bytes=0-":
            # The fill's open-ended walk: the whole file.
            return origin_response(
                206,
                {
                    "content-type": "audio/mpeg",
                    "content-range": "bytes 0-9/10",
                    "content-length": "10",
                    "accept-ranges": "bytes",
                    "cache-control": "public, max-age=60",
                },
                b"0123456789",
            )
        # The listener's own window.
        return origin_response(
            206,
            {
                "content-type": "audio/mpeg",
                "content-range": "bytes 0-4/10",
                "content-length": "5",
                "accept-ranges": "bytes",
                "cache-control": "public, max-age=60",
                "x-auralis-chunk-seconds": "5",
            },
            b"01234",
        )

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    response = get(
        state,
        f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
        headers={"Range": "bytes=0-4"},
    )
    assert response.status_code == 206
    assert response.content == b"01234"
    # Pass-through headers survive the proxy.
    assert response.headers["content-range"] == "bytes 0-4/10"
    assert response.headers["x-auralis-chunk-seconds"] == "5"
    assert "bytes=0-" in calls  # the background fill walked the origin
    # …and the file is now local for everyone after.
    assert (state.cache.dir / "p1.mp3").read_bytes() == b"0123456789"


def test_origin_unreachable_is_a_502(tmp_path: Path) -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    state = make_state(tmp_path, boom)
    sid, exp, sig = signed("p1")
    response = get(state, f"/stream/p1?s={sid}&exp={exp}&sig={sig}")
    assert response.status_code == 502
    assert response.json() == {
        "error": {
            "code": "upstream_error",
            "message": "Audio is not available right now.",
        }
    }


def test_a_non_audio_origin_answer_is_passed_through_but_never_cached(
    tmp_path: Path,
) -> None:
    def origin(request: httpx.Request) -> httpx.Response:
        return origin_response(200, {"content-type": "text/html"}, b"<html>nope</html>")

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    response = get(state, f"/stream/p1?s={sid}&exp={exp}&sig={sig}")
    # The listener hears exactly what the origin answered…
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/html"
    # …but the fill refused it: nothing lands in the cache.
    assert not (state.cache.dir / "p1.mp3").exists()
    assert not (state.cache.dir / "p1.part").exists()


def test_fill_rejects_a_file_larger_than_the_ceiling(tmp_path: Path) -> None:
    def origin(request: httpx.Request) -> httpx.Response:
        return origin_response(
            206,
            {"content-type": "audio/mpeg", "content-range": "bytes 0-99/100"},
            b"x" * 100,
        )

    state = make_state(tmp_path, origin, max_fill_bytes=50)
    sid, exp, sig = signed("p1")
    # The listener still gets its answer; the fill is what refuses.
    response = get(state, f"/stream/p1?s={sid}&exp={exp}&sig={sig}")
    assert response.status_code == 206
    assert not (state.cache.dir / "p1.mp3").exists()
    assert not (state.cache.dir / "p1.part").exists()


def test_a_cold_origin_is_waited_out_not_abandoned(tmp_path: Path) -> None:
    """The failure that kept the deployed cache empty.

    A cold track makes the API answer 503 ``overloaded`` with ``Retry-After`` until
    it has encoded a first block. The fill used to give up on that one answer, so
    every later listener hit the same cold path. It now waits, then fills.
    """
    calls: list[str] = []

    def origin(request: httpx.Request) -> httpx.Response:
        requested = request.headers.get("range", "")
        calls.append(requested)
        if len(calls) <= 2:
            return origin_response(
                503,
                {"content-type": "application/json", "retry-after": "0"},
                b'{"error":{"code":"overloaded"}}',
            )
        return origin_response(
            206,
            {"content-type": "audio/mpeg", "content-range": "bytes 0-9/10"},
            b"0123456789",
        )

    state = make_state(tmp_path, origin, fill_retries=3)
    sid, exp, sig = signed("p1")

    async def go() -> None:
        await fill(state, "p1", forward_query(sid, exp, sig))

    run(go())
    assert (state.cache.dir / "p1.mp3").read_bytes() == b"0123456789"
    # The retries happen inside the fill, not by hammering the endpoint.
    assert calls.count("bytes=0-") == 3


def test_a_fill_gives_up_after_the_retry_budget_and_leaves_no_partial(
    tmp_path: Path,
) -> None:
    def origin(request: httpx.Request) -> httpx.Response:
        return origin_response(
            503, {"content-type": "application/json", "retry-after": "0"}, b"{}"
        )

    state = make_state(tmp_path, origin, fill_retries=2)
    sid, exp, sig = signed("p1")
    with pytest.raises(Retryable):
        run(fill(state, "p1", forward_query(sid, exp, sig)))
    assert not (state.cache.dir / "p1.mp3").exists()
    assert not (state.cache.dir / "p1.part").exists()


def test_a_busy_origin_is_retried_for_the_listener_too(tmp_path: Path) -> None:
    """A media element reads any non-audio body as a dead source: the proxy must
    not hand it the origin's 503 while the origin is merely preparing the track."""
    calls: list[str] = []

    def origin(request: httpx.Request) -> httpx.Response:
        calls.append(request.headers.get("range", ""))
        if len(calls) == 1:
            return origin_response(
                503,
                {"content-type": "application/json", "retry-after": "0"},
                b'{"error":{"code":"overloaded"}}',
            )
        return origin_response(
            206,
            {"content-type": "audio/mpeg", "content-range": "bytes 0-4/10"},
            b"01234",
        )

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    response = get(
        state,
        f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
        headers={"Range": "bytes=0-4"},
    )
    assert response.status_code == 206
    assert response.content == b"01234"


def test_a_permanently_busy_origin_is_a_clean_503_not_a_json_body_under_audio(
    tmp_path: Path,
) -> None:
    def origin(request: httpx.Request) -> httpx.Response:
        return origin_response(
            503, {"content-type": "application/json", "retry-after": "0"}, b"{}"
        )

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    response = get(state, f"/stream/p1?s={sid}&exp={exp}&sig={sig}")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "overloaded"


def test_fill_is_skipped_when_the_file_is_already_local(tmp_path: Path) -> None:
    state = make_state(
        tmp_path, lambda request: httpx.Response(500, content=b"must not be called")
    )
    (state.cache.dir / "p1.mp3").write_bytes(b"0123456789")
    sid, exp, sig = signed("p1")

    async def go() -> None:
        await fill(state, "p1", forward_query(sid, exp, sig))

    run(go())
    assert (state.cache.dir / "p1.mp3").read_bytes() == b"0123456789"


def test_cold_start_in_a_fresh_interpreter() -> None:
    """The Space boots as a fresh ``python app.py``: module-level code must not
    depend on pytest's pre-configured root logger.

    Regression: ``logging.basicConfig(level="info")`` raised
    ``ValueError: Unknown level`` on boot (lowercase names are invalid), which
    crashed the Space before uvicorn ever started.
    """
    import subprocess
    import sys

    env = {
        **os.environ,
        "SESSION_SECRET": "cold-start-secret",
        "LOG_LEVEL": "info",
        "STREAMER_CACHE_DIR": str(Path(__file__).resolve().parents[1] / "stream-cache"),
    }
    proc = subprocess.run(
        [sys.executable, "-c", "import app"],
        cwd=str(Path(__file__).resolve().parents[1]),
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert proc.returncode == 0, proc.stderr


def test_forward_query_keeps_only_the_signed_parameters() -> None:
    assert forward_query("sid1", "1700000000", "abc") == (
        "s=sid1&exp=1700000000&sig=abc"
    )


def test_fill_commits_when_origin_answers_200_whole_file(tmp_path: Path) -> None:
    """Regression: a 200 OK origin body never incremented `offset`, so every
    whole-file fill raised 'origin produced no bytes' and deleted the cache."""
    def origin(request: httpx.Request) -> httpx.Response:
        return origin_response(200, {"content-type": "audio/mpeg", "content-length": "10"}, b"0123456789")

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    run(fill(state, "p1", forward_query(sid, exp, sig)))
    assert (state.cache.dir / "p1.mp3").read_bytes() == b"0123456789"


def test_fill_commits_when_transcoding_finishes_smaller_than_estimate(tmp_path: Path) -> None:
    """While transcoding, the origin advertises an estimated total in Content-Range.
    Once finished, the final file can be smaller, so the next Range hits 416 with
    `bytes */<actual_total>` — that means EOF, not an error."""
    calls: list[str] = []

    def origin(request: httpx.Request) -> httpx.Response:
        rng = request.headers.get("range", "")
        calls.append(rng)
        if rng == "bytes=0-":
            return origin_response(
                206,
                {"content-type": "audio/mpeg", "content-range": "bytes 0-9/100", "content-length": "10"},
                b"0123456789",
            )
        return origin_response(
            416,
            {"content-type": "application/json", "content-range": "bytes */10"},
            b"",
        )

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    run(fill(state, "p1", forward_query(sid, exp, sig)))
    assert (state.cache.dir / "p1.mp3").read_bytes() == b"0123456789"
    assert calls == ["bytes=0-", "bytes=10-"]


def test_head_and_cors_preflight_on_healthz_and_stream(tmp_path: Path) -> None:
    state = make_state(tmp_path)
    (state.cache.dir / "p1.mp3").write_bytes(b"0123456789")
    sid, exp, sig = signed("p1")

    async def go() -> tuple[httpx.Response, httpx.Response, httpx.Response]:
        app.state.streamer = state
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            h_health = await client.head("/healthz")
            h_stream = await client.head(
                f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
                headers={"Range": "bytes=0-3"},
            )
            opt = await client.options(
                f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
                headers={
                    "Origin": "https://auralis.vebox.uz",
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "Range",
                },
            )
            return h_health, h_stream, opt

    h_health, h_stream, opt = run(go())  # type: ignore[misc]
    assert h_health.status_code == 200
    assert h_stream.status_code == 206
    assert h_stream.headers["content-range"] == "bytes 0-3/10"
    assert h_stream.headers["x-streamer"] == "hit"
    assert h_stream.content == b""
    assert opt.status_code == 200
    assert opt.headers["access-control-allow-origin"] == "*"


def test_forward_retries_stale_keepalive_transport_error(tmp_path: Path) -> None:
    calls = {"n": 0}

    def origin(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1 and request.headers.get("range") == "bytes=0-4":
            raise httpx.RemoteProtocolError("server disconnected", request=request)
        return origin_response(
            206,
            {"content-type": "audio/mpeg", "content-range": "bytes 0-4/10", "content-length": "5"},
            b"01234",
        )

    state = make_state(tmp_path, origin)
    sid, exp, sig = signed("p1")
    response = get(
        state,
        f"/stream/p1?s={sid}&exp={exp}&sig={sig}",
        headers={"Range": "bytes=0-4"},
    )
    assert response.status_code == 206
    assert response.content == b"01234"

