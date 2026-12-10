"""Choosing between the Rust streamer and this process for audio bytes.

The chooser must remember a healthy answer, retry a sick one quickly, and never
let a configured-but-dead streamer stop a ticket from being issued.
"""

from __future__ import annotations

import os

import httpx
import pytest

os.environ.setdefault("SESSION_SECRET", "streamer-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.services.streamer import StreamerClient  # noqa: E402

BASE = Settings(
    session_secret="streamer-test-secret",
    environment="test",
    streamer_base_url="http://streamer.internal:7861",
    streamer_public_url="https://stream.example",
    streamer_recheck_seconds=30.0,
)


def client_returning(handler) -> StreamerClient:
    return StreamerClient(BASE, http=httpx.AsyncClient(transport=httpx.MockTransport(handler)))


def warm_health(cache_bytes: int = 6_000_000) -> dict:
    """What the deployed streamer's `/healthz` looks like when it can serve audio."""
    return {
        "status": "ok",
        "version": "0.2.0",
        "cache": {"tracks": 12, "bytes": cache_bytes, "max_bytes": 2_000_000_000},
    }


class TestChooser:
    async def test_healthy_streamer_is_probed_once_and_remembered(self) -> None:
        calls = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            return httpx.Response(200, json=warm_health())

        streamer = client_returning(handler)
        assert await streamer.available() is True
        assert await streamer.available() is True
        assert calls["n"] == 1

    async def test_refused_connection_means_play_here(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("refused", request=request)

        streamer = client_returning(handler)
        assert await streamer.available() is False

    async def test_error_status_means_play_here(self) -> None:
        streamer = client_returning(lambda request: httpx.Response(503, json={"status": "degraded"}))
        assert await streamer.available() is False

    async def test_a_body_without_cache_stats_means_play_here(self) -> None:
        """No cache report → we cannot tell whether it can serve; the origin is safe."""
        streamer = client_returning(lambda request: httpx.Response(200, json={"status": "ok", "extra": 1}))
        assert await streamer.available() is False
        other = client_returning(lambda request: httpx.Response(200, json={}))
        assert await other.available() is False

    async def test_a_warm_streamer_is_handed_the_ticket(self) -> None:
        payload = {"status": "ok", "cache": {"tracks": 12, "bytes": 6_000_000, "max_bytes": 2_000_000_000}}
        streamer = client_returning(lambda request: httpx.Response(200, json=payload))
        assert await streamer.available() is True

    async def test_a_running_but_empty_streamer_is_used_to_start_warming_its_cache(self) -> None:
        """The first request proxies audio while a background fill warms the cache."""
        payload = {"status": "ok", "cache": {"tracks": 0, "bytes": 0, "max_bytes": 2_000_000_000}}
        streamer = client_returning(lambda request: httpx.Response(200, json=payload))
        assert await streamer.available() is True

    def test_unconfigured_streamer_never_hands_out_a_url(self) -> None:
        streamer = StreamerClient(Settings(session_secret="x"))
        assert streamer.stream_url("p" + "a" * 16, "sid", 1, "sig") is None

    def test_url_shape_matches_what_the_streamer_verifies(self) -> None:
        streamer = StreamerClient(BASE)
        url = streamer.stream_url("p" + "a" * 16, "abc", 1_700_000_000, "the-signature")
        assert url == (
            "https://stream.example/stream/paaaaaaaaaaaaaaaa?s=abc&exp=1700000000&sig=the-signature"
        )

    async def test_health_payload_warms_availability_and_default_timeout_allows_cross_space_tls(self) -> None:
        calls = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            return httpx.Response(200, json=warm_health())

        streamer = client_returning(handler)
        assert await streamer.health_payload() is not None
        # Probe already warmed available(), so resolve does not re-probe immediately.
        assert await streamer.available() is True
        assert calls["n"] == 1
        assert Settings().streamer_timeout_seconds >= 2.0
