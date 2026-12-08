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


class TestChooser:
    async def test_healthy_streamer_is_probed_once_and_remembered(self) -> None:
        calls = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            return httpx.Response(200, json={"status": "ok"})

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

    async def test_missing_secret_in_the_answer_means_play_here(self) -> None:
        streamer = client_returning(lambda request: httpx.Response(200, json={"status": "ok", "extra": 1}))
        assert await streamer.available() is True  # the fields the chooser reads are right
        other = client_returning(lambda request: httpx.Response(200, json={}))
        assert await other.available() is False

    def test_unconfigured_streamer_never_hands_out_a_url(self) -> None:
        streamer = StreamerClient(Settings(session_secret="x"))
        assert streamer.stream_url("p" + "a" * 16, "sid", 1, "sig") is None

    def test_url_shape_matches_what_the_streamer_verifies(self) -> None:
        streamer = StreamerClient(BASE)
        url = streamer.stream_url("p" + "a" * 16, "abc", 1_700_000_000, "the-signature")
        assert url == (
            "https://stream.example/stream/paaaaaaaaaaaaaaaa?s=abc&exp=1700000000&sig=the-signature"
        )
