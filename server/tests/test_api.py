"""API contract tests with a mocked upstream.

The service singletons are replaced with fakes, so these tests assert routing,
validation, auth, error shapes and the Range/stream contract without touching
any upstream.
"""

from __future__ import annotations

import os
import time
from dataclasses import replace
from typing import Any, AsyncIterator

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

os.environ.setdefault("SESSION_SECRET", "api-test-secret")
os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("LOG_JSON", "false")
os.environ.setdefault("AUDIO_CACHE_DIR", "/tmp/auralis-api-test-cache")
os.environ.setdefault("ENFORCE_ORIGIN", "false")

from src.api import deps, routes_account, routes_art, routes_catalog, routes_media, routes_system  # noqa: E402
from src.core.config import Settings  # noqa: E402
from src.core.db import Database  # noqa: E402
from src.core.errors import register_error_handlers  # noqa: E402
from src.services.accounts import AccountService  # noqa: E402
from src.services.artwork import ArtworkService  # noqa: E402
from src.services.audio import AudioEntry  # noqa: E402
from src.services.catalog.catalog import Catalog, encode_search_cursor  # noqa: E402
from src.services.catalog.directory import TrackDirectory  # noqa: E402
from src.services.catalog.recommend import Recommender  # noqa: E402
from src.services.status_store import StatusStore  # noqa: E402
from src.services.discovery import encode_cursor  # noqa: E402


def fake_track(track_id: str = "111", **overrides: Any) -> dict[str, Any]:
    base = {
        "id": track_id,
        "title": f"Track {track_id}",
        "artist": {"id": "9", "username": "Tester", "permalink": "tester", "avatar_url": None, "verified": True},
        "artwork": {"small": "s", "medium": "m", "large": "l", "crop": "c"},
        "duration_ms": 200_000,
        "genre": "Electronic",
        "playable": True,
        "playback_count": 4321,
        "likes_count": 123,
        "reposts_count": 7,
        "comment_count": 3,
        "download_count": 0,
        "created_at": "2021-01-01T00:00:00Z",
        "display_date": None,
        "description": "",
        "tags": [],
        "permalink_url": "",
        "license": "all-rights-reserved",
        "label": None,
        "isrc": None,
        "album": None,
        "waveform_url": None,
        "user_favorite": False,
    }
    return {**base, **overrides}


class FakeDiscovery:
    def __init__(self) -> None:
        self.track = fake_track()
        self.calls: list[tuple[str, tuple[Any, ...]]] = []

    async def search_tracks(self, query: str, *, limit: int = 30, offset: int = 0):
        self.calls.append(("search_tracks", (query, limit, offset)))
        items = [fake_track(str(1000 + offset + i)) for i in range(min(limit, 3))]
        return items, (encode_cursor(offset + limit) if offset == 0 else None), 42

    async def search_artists(self, query: str, *, limit: int = 30, offset: int = 0):
        return (
            [
                {
                    "id": "9", "username": "Tester", "permalink": "tester", "avatar_url": None,
                    "banner_url": None, "bio": "hi", "followers_count": 10, "followings_count": 2,
                    "track_count": 3, "playlist_count": 0, "likes_count": 1, "reposts_count": 0,
                    "verified": True, "city": None, "country_code": None,
                    "created_at": "2020-01-01T00:00:00Z", "permalink_url": "",
                }
            ],
            None,
            1,
        )

    async def search_playlists(self, query: str, *, limit: int = 30, offset: int = 0):
        return (
            [
                {
                    "id": "77", "title": "List", "artist": {"id": "9", "username": "Tester", "permalink": "tester", "avatar_url": None, "verified": False},
                    "artwork": None, "track_count": 2, "duration_ms": 1000, "created_at": None,
                    "description": "", "genre": None, "likes_count": 0, "reposts_count": 0,
                    "is_album": False, "permalink_url": "",
                }
            ],
            None,
            1,
        )

    async def get_track(self, track_id: str) -> dict[str, Any]:
        self.calls.append(("get_track", (track_id,)))
        if track_id == "404":
            from src.core.errors import NotFound

            raise NotFound("Track not found.")
        if track_id == "drm":
            from src.core.errors import DrmProtected

            raise DrmProtected()
        return fake_track(track_id)

    async def related(self, track_id: str, *, limit: int = 12, offset: int = 0):
        return [fake_track("222")], None

    async def get_artist(self, artist_id: str) -> dict[str, Any]:
        return (await self.search_artists("x"))[0][0]

    async def artist_tracks(self, artist_id: str, *, limit: int = 24, offset: int = 0):
        return [fake_track("333")], None

    async def get_playlist(self, playlist_id: str) -> dict[str, Any]:
        payload = (await self.search_playlists("x"))[0][0]
        payload["tracks"] = [fake_track("444")]
        return payload

    async def chart_trending(self, *, limit: int = 20, offset: int = 0):
        self.calls.append(("chart_trending", (limit, offset)))
        if offset >= 4:
            return [], None
        page = [fake_track(str(5000 + offset + i)) for i in range(min(limit, 2))]
        return page, encode_cursor(offset + limit)

    async def waveform(self, track_id: str):
        return {"peaks": [0.1, 0.5, 0.9]}

    async def resolve_stream(self, track_id: str) -> dict[str, Any]:
        return {
            "hls_url": "https://example.invalid/playlist.m3u8",
            "http_headers": {"User-Agent": "test"},
            "ext": "m4a",
            "abr": 160,
            "protocol": "hls",
            "is_live": False,
            "duration_ms": 200_000,
            "drm": False,
        }

    async def close(self) -> None:
        return None


class FakeAudio:
    def __init__(self) -> None:
        self.payload = bytes(range(256)) * 400  # 102 400 bytes
        self.entry = AudioEntry(
            track_id="111",
            part_path="/tmp/fake.mp3",
            final_path="/tmp/fake.mp3",
            state="ready",
            total_bytes=len(self.payload),
            duration_ms=200_000,
        )

    def stat(self, track_id: str) -> AudioEntry | None:
        return self.entry if track_id in ("111", "222", "1000") else None

    def peek(self, track_id: str) -> AudioEntry | None:
        return self.stat(track_id)

    def is_cached(self, track_id: str) -> bool:
        return self.stat(track_id) is not None

    async def ensure(self, track_id: str, hls_url: str, headers: dict[str, str], duration_ms: int = 0) -> AudioEntry:
        return self.entry

    async def read_head(self, track_id: str, nbytes: int = 512 * 1024) -> bytes:
        return b""

    async def wait_ready(self, track_id: str, timeout: float = 120.0) -> bool:
        return True

    def stats(self) -> dict[str, object]:
        return {"tracks_cached": 1, "tracks_transcoding": 0, "bytes_cached": len(self.payload), "max_bytes": 1, "disk_free": 1}

    async def shutdown(self) -> None:
        return None

    async def stream_range(self, track_id: str, start: int, end: int | None) -> AsyncIterator[bytes]:
        stop = len(self.payload) if end is None else end + 1
        chunk = 1024
        for offset in range(start, min(stop, len(self.payload)), chunk):
            yield self.payload[offset : offset + chunk]


class FakeLyrics:
    async def get(self, track_id: str, **kwargs: Any) -> dict[str, Any]:
        return {"type": "synced", "lines": [{"t": 1.0, "text": "hello"}], "source": "test", "plain": "hello", "instrumental": False}

    async def close(self) -> None:
        return None


class FakeRecognizer:
    async def identify(self, payload: bytes, content_type: str) -> dict[str, Any]:
        return {
            "matched": True,
            "elapsed_ms": 12,
            "result": {
                "title": "Identified Song",
                "artist": "Identified Artist",
                "cover_url": "https://example/c.jpg",
                "background_url": None,
                "key": "123",
                "album": "Album",
                "released": "2020",
                "genre": "Pop",
            },
        }


@pytest.fixture(scope="module")
def client() -> TestClient:
    cfg = Settings(
        session_secret="api-test-secret",
        environment="test",
        enforce_origin=False,
        require_session=True,
        audio_cache_dir="/tmp/auralis-api-test-cache",
        data_dir="/tmp/auralis-api-test-data",
        stream_token_ttl_seconds=600,
        rate_recognize=100,
        rate_search=1000,
        rate_stream=1000,
        rate_ip=10000,
        rate_session=10000,
        rate_auth=1000,
        auth_lockout_failures=4,
    )
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    register_error_handlers(app)
    for router in (routes_system, routes_catalog, routes_media, routes_art, routes_account):
        app.include_router(router.router, prefix="/api/v1")

    db = Database(":memory:")
    directory = TrackDirectory(db)
    discovery = FakeDiscovery()
    catalog = Catalog(cfg, discovery=discovery, primary=None, directory=directory)  # type: ignore[arg-type]
    accounts = AccountService(db, cfg)
    services = deps.Services(
        settings=cfg,
        discovery=discovery,  # type: ignore[arg-type]
        audio=FakeAudio(),  # type: ignore[arg-type]
        lyrics=FakeLyrics(),  # type: ignore[arg-type]
        recognizer=FakeRecognizer(),  # type: ignore[arg-type]
        sessions=deps.SessionStore(cfg),
        session_limiter=deps.TokenBucketLimiter(10000),
        ip_limiter=deps.TokenBucketLimiter(10000),
        search_limiter=deps.TokenBucketLimiter(10000),
        recognize_limiter=deps.TokenBucketLimiter(1000),
        stream_limiter=deps.TokenBucketLimiter(10000),
        byte_budget=deps.ByteBudget(10**9),
        stream_concurrency=deps.ConcurrencyGuard(8),
        started_at=time.time(),
        db=db,
        directory=directory,
        catalog=catalog,
        recommender=Recommender(catalog, accounts),
        artwork=ArtworkService(cfg, directory, root="/tmp/auralis-api-test-art", guard=None),
        accounts=accounts,
        auth_limiter=deps.TokenBucketLimiter(1000),
        status=StatusStore(db, cfg),
    )
    app.state.services = services
    return TestClient(app)


@pytest.fixture(scope="module")
def auth(client: TestClient) -> dict[str, str]:
    response = client.post("/api/v1/session", json={})
    assert response.status_code == 200, response.text
    return {"X-Session-Token": response.json()["token"]}


class TestSessionAndHealth:
    def test_session_issued(self, client: TestClient) -> None:
        body = client.post("/api/v1/session", json={}).json()
        assert body["token"]
        assert body["ttl"] > 0

    def test_health(self, client: TestClient) -> None:
        response = client.get("/api/v1/healthz")
        assert response.status_code == 200
        body = response.json()
        assert body["status"] in ("ok", "degraded")
        assert "engine_version" in body

    def test_metrics_requires_token(self, client: TestClient) -> None:
        assert client.get("/api/v1/internal/metrics").status_code == 401


class TestAuth:
    def test_search_requires_session(self, client: TestClient) -> None:
        response = client.get("/api/v1/search?q=lofi")
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "session_required"

    def test_garbage_token_rejected(self, client: TestClient) -> None:
        response = client.get("/api/v1/search?q=lofi", headers={"X-Session-Token": "nope.nope"})
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "session_invalid"


class TestCatalog:
    def test_search_tracks(self, client: TestClient, auth: dict[str, str]) -> None:
        response = client.get("/api/v1/search?q=lofi&type=tracks&limit=3", headers=auth)
        assert response.status_code == 200
        body = response.json()
        assert len(body["items"]) == 3
        assert body["items"][0]["id"] == "1000"
        assert body["next_cursor"] == encode_search_cursor(0, 3)

    def test_search_validation(self, client: TestClient, auth: dict[str, str]) -> None:
        assert client.get("/api/v1/search?q=lofi&type=bogus", headers=auth).status_code == 400
        assert client.get("/api/v1/search?q=lofi&limit=999", headers=auth).status_code == 400
        assert client.get("/api/v1/search", headers=auth).status_code == 400

    def test_search_artists_and_playlists(self, client: TestClient, auth: dict[str, str]) -> None:
        artists = client.get("/api/v1/search?q=x&type=artists", headers=auth).json()
        assert artists["items"][0]["username"] == "Tester"
        playlists = client.get("/api/v1/search?q=x&type=playlists", headers=auth).json()
        assert playlists["items"][0]["title"] == "List"

    def test_track_detail_and_404(self, client: TestClient, auth: dict[str, str]) -> None:
        ok = client.get("/api/v1/tracks/111", headers=auth)
        assert ok.status_code == 200
        assert ok.json()["track"]["id"] == "111"
        missing = client.get("/api/v1/tracks/404", headers=auth)
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "not_found"

    def test_malformed_id_rejected(self, client: TestClient, auth: dict[str, str]) -> None:
        assert client.get("/api/v1/tracks/..%2Fetc%2Fpasswd", headers=auth).status_code == 404

    def test_related(self, client: TestClient, auth: dict[str, str]) -> None:
        body = client.get("/api/v1/tracks/111/related", headers=auth).json()
        assert body["items"][0]["id"] == "222"

    def test_artist_and_playlist(self, client: TestClient, auth: dict[str, str]) -> None:
        assert client.get("/api/v1/artists/9", headers=auth).json()["username"] == "Tester"
        assert client.get("/api/v1/artists/9/tracks", headers=auth).json()["items"][0]["id"] == "333"
        playlist = client.get("/api/v1/playlists/77", headers=auth).json()
        assert playlist["tracks"][0]["id"] == "444"

    def test_charts_and_genres(self, client: TestClient, auth: dict[str, str]) -> None:
        assert len(client.get("/api/v1/charts?limit=2", headers=auth).json()["items"]) == 2
        genres = client.get("/api/v1/genres").json()
        assert any(genre["slug"] == "lofi" for genre in genres)
        assert client.get("/api/v1/genres/unknown-genre", headers=auth).status_code == 404

    def test_charts_paginate_with_cursor(self, client: TestClient, auth: dict[str, str]) -> None:
        first = client.get("/api/v1/charts?limit=2", headers=auth).json()
        assert [item["id"] for item in first["items"]] == ["5000", "5001"]
        assert first["next_cursor"]

        second = client.get(f"/api/v1/charts?limit=2&cursor={first['next_cursor']}", headers=auth).json()
        assert [item["id"] for item in second["items"]] == ["5002", "5003"]
        assert {item["id"] for item in first["items"]}.isdisjoint(item["id"] for item in second["items"])

    def test_genre_paginates_with_cursor(self, client: TestClient, auth: dict[str, str]) -> None:
        first = client.get("/api/v1/genres/lofi?limit=3", headers=auth).json()
        assert len(first["items"]) == 3
        assert first["next_cursor"]

        second = client.get(f"/api/v1/genres/lofi?limit=3&cursor={first['next_cursor']}", headers=auth).json()
        seen = {item["id"] for item in first["items"]}
        assert all(item["id"] not in seen for item in second["items"])

    def test_recommendations_prefer_seeds_and_drop_known_tracks(self, client: TestClient, auth: dict[str, str]) -> None:
        body = client.get(
            "/api/v1/recommendations?seeds=111&genres=lofi&exclude=1000&limit=6", headers=auth
        ).json()
        ids = [item["id"] for item in body["items"]]
        assert ids[0] == "222"  # related to the seed outranks genre filler
        assert "1000" not in ids  # the client already knows this one
        assert "111" not in ids  # never recommend the seed back

    def test_recommendations_ignore_junk_input_and_fall_back_to_charts(self, client: TestClient, auth: dict[str, str]) -> None:
        body = client.get(
            "/api/v1/recommendations?seeds=..%2Fetc&genres=not-a-genre&exclude=x&limit=4", headers=auth
        ).json()
        assert body["items"], "an empty shelf should fall back to the chart"
        assert all(item["id"].isdigit() for item in body["items"])

    def test_resolve_issues_signed_url(self, client: TestClient, auth: dict[str, str]) -> None:
        body = client.get("/api/v1/resolve/111", headers=auth).json()
        assert "/api/v1/stream/111" in body["stream_url"]
        assert "sig=" in body["stream_url"] and "exp=" in body["stream_url"]

    def test_lyrics(self, client: TestClient, auth: dict[str, str]) -> None:
        body = client.get("/api/v1/lyrics/111", headers=auth).json()
        assert body["type"] == "synced"
        assert body["lines"][0]["text"] == "hello"


class TestStreamerTickets:
    """A healthy streamer gets the audio; a sick one must not stop playback."""

    @staticmethod
    def _attach(client: TestClient, handler) -> None:
        from src.services.streamer import StreamerClient

        services = client.app.state.services
        settings = replace(
            services.settings,
            streamer_base_url="http://streamer.internal:7861",
            streamer_public_url="https://stream.example",
        )
        services.streamer = StreamerClient(settings, http=httpx.AsyncClient(transport=httpx.MockTransport(handler)))

    WARM = {
        "status": "ok",
        "version": "0.2.0",
        "cache": {"tracks": 4, "bytes": 2_000_000, "max_bytes": 2_000_000_000},
    }

    def test_resolve_points_at_a_healthy_streamer(self, client: TestClient, auth: dict[str, str]) -> None:
        self._attach(client, lambda request: httpx.Response(200, json=self.WARM))
        try:
            body = client.get("/api/v1/resolve/111", headers=auth).json()
            assert body["stream_url"].startswith("https://stream.example/stream/111?")
            assert "sig=" in body["stream_url"] and "exp=" in body["stream_url"]
        finally:
            client.app.state.services.streamer = None

    def test_resolve_stays_local_while_the_streamer_cache_is_empty(
        self, client: TestClient, auth: dict[str, str]
    ) -> None:
        """Right after a Space restart the streamer is up but cold; every ticket it
        got would be a two-hop miss, so audio comes from this process until it warms."""
        cold = {**self.WARM, "cache": {"tracks": 0, "bytes": 0, "max_bytes": 2_000_000_000}}
        self._attach(client, lambda request: httpx.Response(200, json=cold))
        try:
            body = client.get("/api/v1/resolve/111", headers=auth).json()
            assert body["stream_url"].startswith("/api/v1/stream/111?")
        finally:
            client.app.state.services.streamer = None

    def test_resolve_falls_back_when_the_streamer_is_down(self, client: TestClient, auth: dict[str, str]) -> None:
        def refuse(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("refused", request=request)

        self._attach(client, refuse)
        try:
            body = client.get("/api/v1/resolve/111", headers=auth).json()
            assert "/api/v1/stream/111" in body["stream_url"]
        finally:
            client.app.state.services.streamer = None


class TestStreaming:
    def _signed(self, client: TestClient, auth: dict[str, str], track: str = "111") -> str:
        return client.get(f"/api/v1/resolve/{track}", headers=auth).json()["stream_url"]

    def test_full_request_returns_200_with_length(self, client: TestClient, auth: dict[str, str]) -> None:
        url = self._signed(client, auth)
        response = client.get(url)
        assert response.status_code == 200
        assert response.headers["accept-ranges"] == "bytes"
        assert response.headers["content-type"] == "audio/mpeg"
        assert int(response.headers["content-length"]) == 102_400

    def test_range_request_returns_206(self, client: TestClient, auth: dict[str, str]) -> None:
        url = self._signed(client, auth)
        response = client.get(url, headers={"Range": "bytes=0-1023"})
        assert response.status_code == 206
        assert response.headers["content-range"] == "bytes 0-1023/102400"
        assert len(response.content) == 1024

    def test_open_ended_range_caps_at_fifteen_second_block_for_large_tracks(self, client: TestClient, auth: dict[str, str]) -> None:
        audio = client.app.state.services.audio
        orig_payload = audio.payload
        orig_total = audio.entry.total_bytes
        orig_dur = getattr(audio.entry, "duration_ms", 0)
        try:
            audio.payload = b"m" * (2 * 1024 * 1024)
            audio.entry.total_bytes = len(audio.payload)
            audio.entry.duration_ms = 100_000  # 100s track -> ~315 KB per 15s block
            url = self._signed(client, auth)
            first = client.get(url, headers={"Range": "bytes=0-"})
            assert first.status_code == 206
            assert first.headers["x-auralis-chunk-seconds"] == "15"
            assert 256 * 1024 <= len(first.content) <= 512 * 1024
            assert len(first.content) < len(audio.payload)
            second = client.get(url, headers={"Range": f"bytes={len(first.content)}-"})
            assert second.status_code == 206
            assert second.headers["content-range"].startswith(f"bytes {len(first.content)}-")
        finally:
            audio.payload = orig_payload
            audio.entry.total_bytes = orig_total
            audio.entry.duration_ms = orig_dur

    def test_unsatisfiable_range_returns_416(self, client: TestClient, auth: dict[str, str]) -> None:
        url = self._signed(client, auth)
        response = client.get(url, headers={"Range": "bytes=999999-"})
        assert response.status_code == 416
        assert response.headers["content-range"] == "bytes */102400"

    def test_missing_signature_rejected(self, client: TestClient) -> None:
        response = client.get("/api/v1/stream/111")
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "stream_link_invalid"

    def test_tampered_signature_rejected(self, client: TestClient, auth: dict[str, str]) -> None:
        url = self._signed(client, auth)
        response = client.get(url[:-3] + "AAA")
        assert response.status_code == 403

    def test_expired_link_rejected(self, client: TestClient, auth: dict[str, str]) -> None:
        from src.core.security import stream_signature

        services = client.app.state.services
        past = int(time.time()) - 5
        sig = stream_signature(services.settings.session_secret, "111", "sid", past)
        response = client.get(f"/api/v1/stream/111?s=sid&exp={past}&sig={sig}")
        assert response.status_code == 403

    def test_recognize(self, client: TestClient, auth: dict[str, str]) -> None:
        response = client.post(
            "/api/v1/recognize",
            data=b"fake-audio-bytes",
            headers={**auth, "Content-Type": "audio/webm"},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["matched"] is True
        assert body["result"]["title"] == "Identified Song"

    def test_recognize_requires_session(self, client: TestClient) -> None:
        response = client.post("/api/v1/recognize", data=b"x", headers={"Content-Type": "audio/webm"})
        assert response.status_code == 401


class TestDiagnostics:
    """`/healthz` and `/diagnostics/catalog` must explain empty catalogues."""

    def test_health_reports_upstream_state(self, client: TestClient) -> None:
        body = client.get("/api/v1/healthz").json()
        assert "catalogue" in body["upstream"]

    def test_catalog_diagnostics_reports_each_upstream_path(
        self, client: TestClient, auth: dict[str, str]
    ) -> None:
        response = client.get("/api/v1/diagnostics/catalog", headers=auth)
        assert response.status_code == 200
        body = response.json()
        assert set(body["checks"]) == {"discovery_key", "discovery_chart", "discovery_search"}
        assert all("ok" in check for check in body["checks"].values())
        assert isinstance(body["verdict"], str)

    def test_catalog_diagnostics_reports_failures_instead_of_500(
        self, client: TestClient, auth: dict[str, str]
    ) -> None:
        services = client.app.state.services
        discovery = services.discovery

        async def broken(*_args: Any, **_kwargs: Any):
            raise RuntimeError("upstream exploded")

        discovery.chart_trending = broken  # type: ignore[assignment]
        try:
            body = client.get("/api/v1/diagnostics/catalog", headers=auth).json()
        finally:
            del discovery.chart_trending
        assert body["ok"] is False
        assert body["checks"]["discovery_chart"]["ok"] is False
        # A failed probe reports a short code; the exception text (which can carry
        # upstream addresses) never leaves the process.
        assert body["checks"]["discovery_chart"]["code"] == "failed"
        assert "upstream exploded" not in str(body)
