"""Unit tests: primitives with no network dependency."""

from __future__ import annotations

import asyncio
import contextlib
import os
import socket
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

os.environ.setdefault("SESSION_SECRET", "test-secret-0123456789")
os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("LOG_JSON", "false")
os.environ.setdefault("AUDIO_CACHE_DIR", "/tmp/auralis-test-cache")

from src.core.config import Settings  # noqa: E402
from src.core.errors import (  # noqa: E402
    RateLimited,
    SessionInvalid,
    StreamLinkInvalid,
    register_error_handlers,
)
from src.core.ratelimit import ByteBudget, ConcurrencyGuard, TokenBucketLimiter  # noqa: E402
from src.core.security import (  # noqa: E402
    SessionStore,
    client_ip,
    fingerprint,
    ip_prefix,
    make_stream_url,
    origin_allowed,
    stream_signature,
    verify_stream_link,
)
from src.api import deps, routes_catalog, routes_system  # noqa: E402
from src.api.routes_media import parse_range  # noqa: E402
from src.services.lyrics import LyricsService  # noqa: E402
from src.services.discovery import artwork_variants, decode_cursor, upgrade_artwork  # noqa: E402


def settings(**overrides: object) -> Settings:
    base = Settings(session_secret="unit-test-secret", environment="test")
    return Settings(**{**base.__dict__, **overrides})


# --------------------------------------------------------------------------- #
# sessions
# --------------------------------------------------------------------------- #
class TestSessions:
    def test_issue_and_decode(self) -> None:
        store = SessionStore(settings())
        token, session = store.issue("203.0.113.7", "pytest-agent", verified=True)
        decoded = store.decode(token, "203.0.113.7", "pytest-agent")
        assert decoded.sid == session.sid
        assert decoded.verified is True

    def test_rejects_tampered_signature(self) -> None:
        store = SessionStore(settings())
        token, _ = store.issue("203.0.113.7", "pytest-agent", verified=False)
        body, signature = token.rsplit(".", 1)
        forged = f"{body}.{signature[:-4]}AAAA"
        with pytest.raises(SessionInvalid):
            store.decode(forged, "203.0.113.7", "pytest-agent")

    def test_rejects_other_user_agent(self) -> None:
        store = SessionStore(settings())
        token, _ = store.issue("203.0.113.7", "pytest-agent", verified=False)
        with pytest.raises(SessionInvalid):
            store.decode(token, "203.0.113.7", "different-agent")

    def test_rejects_other_subnet(self) -> None:
        store = SessionStore(settings())
        token, _ = store.issue("203.0.113.7", "pytest-agent", verified=False)
        # Same /24 is allowed (mobile networks rotate within a prefix)…
        assert store.decode(token, "203.0.113.99", "pytest-agent")
        # …a different /24 is not.
        with pytest.raises(SessionInvalid):
            store.decode(token, "198.51.100.4", "pytest-agent")

    def test_revocation_is_immediate(self) -> None:
        store = SessionStore(settings())
        token, session = store.issue("203.0.113.7", "pytest-agent", verified=False)
        store.revoke(session.sid)
        with pytest.raises(SessionInvalid):
            store.decode(token, "203.0.113.7", "pytest-agent")

    def test_expiry(self) -> None:
        store = SessionStore(settings(session_ttl_seconds=-1))
        token, _ = store.issue("203.0.113.7", "pytest-agent", verified=False)
        with pytest.raises(SessionInvalid):
            store.decode(token, "203.0.113.7", "pytest-agent")


# --------------------------------------------------------------------------- #
# stream links
# --------------------------------------------------------------------------- #
class TestStreamLinks:
    def test_valid_link_verifies(self) -> None:
        cfg = settings()
        url = make_stream_url(cfg, "12345", "sid-abc")
        query = dict(part.split("=", 1) for part in url.split("?")[1].split("&"))
        verify_stream_link(cfg, "12345", query["s"], query["exp"], query["sig"])

    def test_expired_link_rejected(self) -> None:
        cfg = settings()
        past = int(time.time()) - 10
        sig = stream_signature(cfg.session_secret, "12345", "sid-abc", past)
        with pytest.raises(StreamLinkInvalid):
            verify_stream_link(cfg, "12345", "sid-abc", str(past), sig)

    def test_track_substitution_rejected(self) -> None:
        cfg = settings()
        future = int(time.time()) + 600
        sig = stream_signature(cfg.session_secret, "12345", "sid-abc", future)
        with pytest.raises(StreamLinkInvalid):
            verify_stream_link(cfg, "99999", "sid-abc", str(future), sig)

    def test_session_substitution_rejected(self) -> None:
        cfg = settings()
        future = int(time.time()) + 600
        sig = stream_signature(cfg.session_secret, "12345", "sid-abc", future)
        with pytest.raises(StreamLinkInvalid):
            verify_stream_link(cfg, "12345", "sid-other", str(future), sig)


# --------------------------------------------------------------------------- #
# client ip / origin
# --------------------------------------------------------------------------- #
class TestClientIp:
    def test_uses_rightmost_forwarded_entry(self) -> None:
        # A client that prepends a fake address must not be believed.
        headers = {"x-forwarded-for": "1.2.3.4, 203.0.113.7"}
        assert client_ip(headers, "10.0.0.1") == "203.0.113.7"

    def test_falls_back_to_peer(self) -> None:
        assert client_ip({}, "203.0.113.9") == "203.0.113.9"

    def test_garbage_header_ignored(self) -> None:
        assert client_ip({"x-forwarded-for": "not-an-ip"}, "203.0.113.9") == "203.0.113.9"

    def test_prefix_grouping(self) -> None:
        assert ip_prefix("203.0.113.7") == "203.0.113.0/24"
        assert ip_prefix("2001:db8:1234:5678::1") == "2001:db8:1234::/48"

    def test_fingerprint_is_stable_across_subnet(self) -> None:
        assert fingerprint("203.0.113.7", "ua") == fingerprint("203.0.113.200", "ua")


class TestOriginPolicy:
    def test_allows_listed_origin(self) -> None:
        cfg = settings(allowed_origins=("https://music.example.org",))
        assert origin_allowed(cfg, "https://music.example.org", None) is True

    def test_rejects_unlisted_origin(self) -> None:
        cfg = settings(allowed_origins=("https://music.example.org",))
        assert origin_allowed(cfg, "https://evil.example", None) is False

    def test_referer_can_stand_in(self) -> None:
        cfg = settings(allowed_origins=("https://music.example.org",))
        assert origin_allowed(cfg, None, "https://music.example.org/track/1") is True

    def test_enforcement_off_allows_everything(self) -> None:
        cfg = settings(allowed_origins=(), enforce_origin=False)
        assert origin_allowed(cfg, "https://anything.example", None) is True


# --------------------------------------------------------------------------- #
# rate limiting
# --------------------------------------------------------------------------- #
class TestRateLimit:
    def test_bucket_drains_then_blocks(self) -> None:
        limiter = TokenBucketLimiter(per_minute=60, burst=3)
        for _ in range(3):
            limiter.check("key")
        with pytest.raises(RateLimited):
            limiter.check("key")

    def test_keys_are_independent(self) -> None:
        limiter = TokenBucketLimiter(per_minute=60, burst=1)
        limiter.check("a")
        limiter.check("b")  # must not raise

    def test_retry_after_is_sane(self) -> None:
        limiter = TokenBucketLimiter(per_minute=6, burst=1)
        limiter.check("k")
        try:
            limiter.check("k")
        except RateLimited as exc:
            assert 1 <= exc.retry_after <= 60

    def test_byte_budget(self) -> None:
        budget = ByteBudget(limit_bytes=1000)
        budget.charge("ip", 600)
        assert budget.would_exceed("ip", 500) is True
        assert budget.would_exceed("ip", 300) is False

    def test_concurrency_guard(self) -> None:
        guard = ConcurrencyGuard(limit=2)
        assert guard.acquire("s") is True
        assert guard.acquire("s") is True
        assert guard.acquire("s") is False
        guard.release("s")
        assert guard.acquire("s") is True


# --------------------------------------------------------------------------- #
# range parsing
# --------------------------------------------------------------------------- #
class TestRangeParsing:
    @pytest.mark.parametrize(
        ("header", "size", "expected"),
        [
            ("bytes=0-499", 1000, (0, 499)),
            ("bytes=500-", 1000, (500, None)),
            ("bytes=-200", 1000, (800, 999)),
            ("bytes=0-", 1000, (0, None)),
            ("bytes=999-999", 1000, (999, 999)),
        ],
    )
    def test_valid(self, header: str, size: int, expected: tuple[int, int | None]) -> None:
        assert parse_range(header, size) == expected

    def test_absent_header(self) -> None:
        assert parse_range(None, 1000) is None

    @pytest.mark.parametrize("header", ["bytes=5-1", "items=0-10", "bytes=abc-def", "bytes=-", "bytes=1000-"])
    def test_invalid(self, header: str) -> None:
        assert parse_range(header, 1000) is None

    def test_suffix_unknown_size(self) -> None:
        assert parse_range("bytes=-100", None) is None


# --------------------------------------------------------------------------- #
# lyrics cleaning / parsing
# --------------------------------------------------------------------------- #
class TestLyrics:
    def test_strips_noise_from_titles(self) -> None:
        service = LyricsService(settings())
        assert service.clean_title("Blinding Lights (Official Video)") == "Blinding Lights"
        assert service.clean_title("Song [Free Download]") == "Song"
        assert service.clean_title("Track (feat. Someone)") == "Track"

    def test_splits_artist_from_title(self) -> None:
        service = LyricsService(settings())
        artist, title = service.split_artist("The Weeknd - Blinding Lights", "uploader")
        assert artist == "The Weeknd"
        assert title == "Blinding Lights"

    def test_keeps_plain_titles(self) -> None:
        service = LyricsService(settings())
        assert service.split_artist("Blinding Lights", "The Weeknd") == ("The Weeknd", "Blinding Lights")

    def test_parses_lrc(self) -> None:
        lrc = "[00:12.50]First line\n[00:15.00]Second line\n[01:02.25]Third"
        lines = LyricsService._parse_lrc(lrc)
        assert [round(line["t"], 2) for line in lines] == [12.5, 15.0, 62.25]
        assert lines[0]["text"] == "First line"

    def test_lrc_without_timestamps_is_empty(self) -> None:
        assert LyricsService._parse_lrc("no timestamps here") == []

    def test_similarity_scoring_prefers_same_song(self) -> None:
        exact = {"trackName": "Blinding Lights", "artistName": "The Weeknd", "duration": 200}
        wrong = {"trackName": "Different Song", "artistName": "Other", "duration": 200}
        good = LyricsService._score(exact, "Blinding Lights", "The Weeknd", 200_000)
        bad = LyricsService._score(wrong, "Blinding Lights", "The Weeknd", 200_000)
        assert good > bad


# --------------------------------------------------------------------------- #
# discovery helpers
# --------------------------------------------------------------------------- #
class TestDiscoveryHelpers:
    def test_artwork_variants(self) -> None:
        variants = artwork_variants("https://img.example.test/artworks-abc-large.jpg")
        assert variants["large"].endswith("-t500x500.jpg")
        assert variants["small"].endswith("-t120x120.jpg")

    def test_upgrade_artwork(self) -> None:
        assert upgrade_artwork("https://img.example.test/artworks-abc-large.jpg") == (
            "https://img.example.test/artworks-abc-t500x500.jpg"
        )
        assert upgrade_artwork(None) is None

    def test_cursor_round_trip(self) -> None:
        from src.services.discovery import _cursor_from_next

        cursor = _cursor_from_next("https://catalogue.example.test/search/tracks?offset=48&limit=24", 24)
        assert decode_cursor(cursor) == 48
        assert decode_cursor(None) == 0
        assert decode_cursor("garbage") == 0

    @staticmethod
    def _svc_track(**overrides):  # type: ignore[no-untyped-def]
        from src.services.discovery import DiscoveryClient

        raw = {
            "id": 42,
            "title": "Song",
            "duration": 200_000,
            "streamable": True,
            "user": {"id": 7, "username": "Artist"},
        }
        raw.update(overrides)
        return DiscoveryClient().track(raw)

    def test_list_filter_drops_over_30_min(self) -> None:
        assert self._svc_track(duration=31 * 60 * 1000)["playable"] is False
        assert self._svc_track(duration=29 * 60 * 1000)["playable"] is True
        assert self._svc_track(duration=0)["playable"] is True  # unknown kept

    def test_list_filter_drops_drm_only(self) -> None:
        media = {"media": {"transcodings": [{"format": {"protocol": "ctr-encrypted"}}]}}
        track = self._svc_track(**media)
        assert track["drm"] is True
        assert track["playable"] is False

    def test_list_filter_keeps_mixed_renditions(self) -> None:
        media = {"media": {"transcodings": [
            {"format": {"protocol": "ctr-encrypted"}},
            {"format": {"protocol": "hls"}},
        ]}}
        assert self._svc_track(**media)["playable"] is True


# --------------------------------------------------------------------------- ports
class TestProcessControl:
    """The Space must own the port it advertises — see src/core/process_control.py."""

    def test_pick_port_returns_preferred_when_free(self) -> None:
        from src.core.process_control import pick_port

        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            free = probe.getsockname()[1]
        probe.close()  # released again
        assert pick_port(free) == free

    def test_pick_port_moves_off_a_taken_port(self) -> None:
        from src.core.process_control import pick_port

        holder = socket.socket()
        holder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        holder.bind(("0.0.0.0", 0))
        holder.listen(1)
        taken = holder.getsockname()[1]
        try:
            chosen = pick_port(taken)
            assert chosen != taken
            assert chosen > taken
        finally:
            holder.close()

    def test_claim_port_locally_keeps_moving_off_a_taken_port(self) -> None:
        from src.core.process_control import claim_port

        holder = socket.socket()
        holder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        holder.bind(("0.0.0.0", 0))
        holder.listen(1)
        taken = holder.getsockname()[1]
        try:
            assert claim_port(taken, hosted=False) != taken
        finally:
            holder.close()

    def test_claim_port_hosted_takes_a_free_port_immediately(self) -> None:
        from src.core.process_control import claim_port

        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            free = probe.getsockname()[1]
        probe.close()
        assert claim_port(free, hosted=True, wait=0.2) == free

    def test_claim_port_hosted_exits_when_the_port_never_frees(self) -> None:
        from src.core.process_control import claim_port

        holder = socket.socket()
        holder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        holder.bind(("0.0.0.0", 0))
        holder.listen(1)
        taken = holder.getsockname()[1]
        try:
            with pytest.raises(SystemExit):
                claim_port(taken, hosted=True, wait=0.2)
        finally:
            holder.close()

    def test_verify_bound_sees_a_real_listener(self) -> None:
        from src.core.process_control import verify_bound

        holder = socket.socket()
        holder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        holder.bind(("0.0.0.0", 0))
        holder.listen(1)
        port = holder.getsockname()[1]
        try:
            assert verify_bound(port) is True
        finally:
            holder.close()

    def test_normalize_advertised_port_rewrites_both_fields(self) -> None:
        from src.core.process_control import normalize_advertised_port

        class Fake:
            server_port = 7860
            config = {"root": "http://0.0.0.0:7860"}

        fake = Fake()
        normalize_advertised_port(fake, 9000)
        assert fake.server_port == 9000
        assert fake.config["root"] == "http://0.0.0.0:9000"


@pytest.mark.asyncio
async def test_quiesce_queue_stops_idle_polling() -> None:
    """Gradio's 1 ms idle poll costs ~5 % of a core; the parker must stop it."""

    from src.core.process_control import quiesce_queue

    class FakeQueue:
        stopped = False
        started = 0

        def __len__(self) -> int:
            return 0

        def start(self) -> None:
            FakeQueue.started += 1

    class FakeBlocks:
        _queue = FakeQueue()

    blocks = FakeBlocks()
    task = asyncio.create_task(quiesce_queue(blocks, initial_delay=0.0))
    await asyncio.sleep(0.2)
    assert blocks._queue.stopped is True
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task


# ---------------------------------------------------------------------------- cors
class TestCors:
    """The browser client lives on a different origin; preflights must pass."""

    def _app(self):
        from src.core.cors import CorsMiddleware

        seen = {}

        async def endpoint(scope, receive, send):
            seen["method"] = scope["method"]
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"ok"})

        # The middleware now takes Settings and compiles the same OriginPolicy
        # the API gate uses; test env keeps the port-flexible localhost rule off
        # so the assertion stays exact.
        cfg = settings(
            allowed_origins=("http://localhost:4321",),
            environment="production",
        )
        return CorsMiddleware(endpoint, settings=cfg), seen

    @pytest.mark.asyncio
    async def test_preflight_is_answered_without_reaching_the_app(self) -> None:
        app, seen = self._app()
        messages = []

        scope = {
            "type": "http",
            "method": "OPTIONS",
            "headers": [
                (b"origin", b"http://localhost:4321"),
                (b"access-control-request-method", b"GET"),
            ],
            "path": "/api/v1/search",
        }

        async def receive():
            return {"type": "http.request"}

        async def send(message):
            messages.append(message)

        await app(scope, receive, send)
        assert messages[0]["status"] == 204
        headers = dict(messages[0]["headers"])
        assert headers[b"access-control-allow-origin"] == b"http://localhost:4321"
        assert b"x-session-token" in headers[b"access-control-allow-headers"]
        assert "method" not in seen  # endpoint never ran

    @pytest.mark.asyncio
    async def test_unlisted_origin_preflight_is_refused(self) -> None:
        app, _ = self._app()
        messages = []

        scope = {
            "type": "http",
            "method": "OPTIONS",
            "headers": [
                (b"origin", b"https://evil.example"),
                (b"access-control-request-method", b"GET"),
            ],
            "path": "/api/v1/search",
        }

        async def receive():
            return {"type": "http.request"}

        async def send(message):
            messages.append(message)

        await app(scope, receive, send)
        assert messages[0]["status"] == 403

    @pytest.mark.asyncio
    async def test_actual_response_carries_the_header(self) -> None:
        app, _ = self._app()
        messages = []

        scope = {
            "type": "http",
            "method": "GET",
            "headers": [(b"origin", b"http://localhost:4321")],
            "path": "/api/v1/stream/1",
        }

        async def receive():
            return {"type": "http.request"}

        async def send(message):
            messages.append(message)

        await app(scope, receive, send)
        headers = dict(messages[0]["headers"])
        assert headers[b"access-control-allow-origin"] == b"http://localhost:4321"
        assert b"content-range" in headers[b"access-control-expose-headers"]


# ----------------------------------------------------------------------- blocklist
class TestBlocklist:
    """A rights-holder block must stop streaming, not just hide a link."""

    def test_missing_file_is_an_empty_list(self, tmp_path) -> None:
        from src.core.blocklist import load_blocklist

        assert load_blocklist(str(tmp_path / "nope.json")).empty

    def test_artist_block_covers_their_tracks(self, tmp_path) -> None:
        from src.core.blocklist import load_blocklist

        path = tmp_path / "blocklist.json"
        path.write_text('{"tracks": ["1"], "artists": ["99"]}')
        blocklist = load_blocklist(str(path))
        assert blocklist.blocks("1")
        assert blocklist.blocks("2", "99")
        assert not blocklist.blocks("2", "100")

    def test_ids_compare_as_strings_not_ints(self, tmp_path) -> None:
        from src.core.blocklist import load_blocklist

        path = tmp_path / "blocklist.json"
        path.write_text('{"tracks": ["123456"]}')
        blocklist = load_blocklist(str(path))
        assert blocklist.blocks(123456)  # int from upstream JSON

    def test_malformed_file_does_not_take_the_api_down(self, tmp_path) -> None:
        from src.core.blocklist import load_blocklist

        path = tmp_path / "blocklist.json"
        path.write_text("{oops")
        assert load_blocklist(str(path)).empty

    def test_shipped_blocklist_parses(self) -> None:
        from src.core.blocklist import default_path, load_blocklist

        blocklist = load_blocklist(default_path())
        assert isinstance(blocklist.tracks, frozenset)


# --------------------------------------------------------------------------- #
# ZeroGPU startup report (uvicorn-served Spaces never call Blocks.launch)
# --------------------------------------------------------------------------- #
class TestZeroGpuStartupReport:
    def test_noop_without_zerogpu_env(self, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        from src.core.zero_gpu import report_zero_gpu_startup

        monkeypatch.delenv("SPACES_ZERO_GPU", raising=False)
        assert report_zero_gpu_startup() is False

    def test_sends_report_on_zerogpu(self, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        import sys
        import types

        from src.core.zero_gpu import report_zero_gpu_startup

        calls: list[bool] = []
        fake_zero = types.SimpleNamespace(startup=lambda: calls.append(True))
        fake_spaces = types.ModuleType("spaces")
        fake_spaces.zero = fake_zero  # type: ignore[attr-defined]
        monkeypatch.setenv("SPACES_ZERO_GPU", "true")
        monkeypatch.setitem(sys.modules, "spaces", fake_spaces)
        monkeypatch.setitem(sys.modules, "spaces.zero", fake_zero)
        assert report_zero_gpu_startup() is True
        assert calls == [True]

    def test_failed_report_never_raises(self, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        import sys
        import types

        from src.core.zero_gpu import report_zero_gpu_startup

        def boom() -> None:
            raise RuntimeError("device api down")

        fake_zero = types.SimpleNamespace(startup=boom)
        fake_spaces = types.ModuleType("spaces")
        fake_spaces.zero = fake_zero  # type: ignore[attr-defined]
        monkeypatch.setenv("SPACES_ZERO_GPU", "true")
        monkeypatch.setitem(sys.modules, "spaces", fake_spaces)
        monkeypatch.setitem(sys.modules, "spaces.zero", fake_zero)
        assert report_zero_gpu_startup() is False


class TestCorsMiddlewareShape:
    def test_middleware_reads_the_shared_policy(self) -> None:
        # Guards the wiring: constructing CORS with a stale keyword list is what
        # silently produced a client where /session worked and nothing else did.
        from src.core.cors import CorsMiddleware

        cfg = settings(allowed_origins=("https://music.example.org",), environment="production")
        policy = CorsMiddleware(lambda *_: None, settings=cfg).policy  # type: ignore[arg-type]
        assert policy.active is True
        assert policy.matches("https://music.example.org") is True
        assert policy.matches("https://other.example") is False


class TestStatusPage:
    def test_status_page_builds_with_gpu_probe(self) -> None:
        # Regression: build_status_page once referenced an undefined
        # gpu_probe, so the mount silently fell back to plain text and no
        # @spaces.GPU function was ever registered on the Space.
        from src.status_page import build_status_page, gpu_probe

        blocks, _css, _js = build_status_page()
        assert blocks is not None
        assert callable(gpu_probe)
        assert gpu_probe() == "GPU: ZeroGPU ready"


# --------------------------------------------------------------------------- #
# origin policy (regression: "session 200, every catalogue call 403")
# --------------------------------------------------------------------------- #
class TestOriginPatterns:
    def test_wildcard_subdomain_matches_any_depth(self) -> None:
        cfg = settings(allowed_origins=("https://*.workers.dev",))
        assert origin_allowed(cfg, "https://auralis-client.maxmudov8883.workers.dev", None) is True
        assert origin_allowed(cfg, "https://auralis.vebox.uz", None) is False
        assert origin_allowed(cfg, "https://a.b.example.workers.dev", None) is True

    def test_wildcard_does_not_match_bare_suffix_or_lookalike(self) -> None:
        cfg = settings(allowed_origins=("https://*.workers.dev",))
        assert origin_allowed(cfg, "https://workers.dev", None) is False
        assert origin_allowed(cfg, "https://evil-workers.dev", None) is False
        assert origin_allowed(cfg, "http://auralis-client.maxmudov8883.workers.dev", None) is False

    def test_trailing_slash_and_path_are_normalised(self) -> None:
        cfg = settings(allowed_origins=("https://music.example.org/",))
        assert origin_allowed(cfg, "https://music.example.org:443/x?y=1", None) is True
        assert origin_allowed(cfg, "HTTPS://Music.Example.Org", None) is True

    def test_schemeless_entry_is_https(self) -> None:
        cfg = settings(allowed_origins=("music.example.org",))
        assert origin_allowed(cfg, "https://music.example.org", None) is True

    def test_null_origin_rejected(self) -> None:
        cfg = settings(allowed_origins=("https://music.example.org",))
        assert origin_allowed(cfg, "null", None) is False

    def test_absent_headers_are_allowed(self) -> None:
        # curl / SSR / uptime checks send no Origin and no Referer.
        cfg = settings(allowed_origins=("https://music.example.org",))
        assert origin_allowed(cfg, None, None) is True

    def test_local_dev_allows_any_port_but_production_does_not(self) -> None:
        dev = settings(allowed_origins=("http://localhost:4321",), environment="development")
        assert origin_allowed(dev, "http://localhost:5199", None) is True
        prod = settings(allowed_origins=("http://localhost:4321",), environment="production")
        assert origin_allowed(prod, "http://localhost:5199", None) is False

    def test_shipped_defaults_cover_the_deployments(self) -> None:
        # An empty ALLOWED_ORIGINS on the Space must not black-hole the client.
        from src.core.config import DEFAULT_ALLOWED_ORIGINS

        cfg = settings(allowed_origins=DEFAULT_ALLOWED_ORIGINS, environment="production")
        assert origin_allowed(cfg, "https://auralis-client.maxmudov8883.workers.dev", None) is True
        assert origin_allowed(cfg, "https://auralis.vebox.uz", None) is True
        assert origin_allowed(cfg, "https://ahmadjon09-jdsa8d.hf.space", None) is True
        assert origin_allowed(cfg, "https://evil.example", None) is False

    def test_shipped_defaults_cover_the_web_apps_own_dev_and_preview_ports(self) -> None:
        # `npm run dev` (5173) and `npm run preview` (4173) talk to a real API through their
        # proxy; the browser's Origin is the dev server's. Left out, a developer gets a
        # 403 on every call but the session, which looks exactly like an auth bug.
        from src.core.config import DEFAULT_ALLOWED_ORIGINS

        cfg = settings(allowed_origins=DEFAULT_ALLOWED_ORIGINS, environment="production")
        for origin in ("http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173"):
            assert origin_allowed(cfg, origin, None) is True, origin
        # a different local port is still refused in production: the list is exact
        assert origin_allowed(cfg, "http://localhost:5199", None) is False


class TestCorsAgreesWithOriginGate:
    """CORS and the origin gate must never disagree — that is the 200/403 split."""

    def _client(self, **overrides: object) -> TestClient:
        from src.core.cors import CorsMiddleware

        cfg = settings(**overrides)
        app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
        register_error_handlers(app)
        app.add_middleware(CorsMiddleware, settings=cfg)
        app.include_router(routes_system.router, prefix="/api/v1")
        app.include_router(routes_catalog.router, prefix="/api/v1")
        services = deps.Services(
            settings=cfg,
            discovery=object(),  # type: ignore[arg-type]  # never reached
            audio=object(),  # type: ignore[arg-type]
            lyrics=object(),  # type: ignore[arg-type]
            recognizer=object(),  # type: ignore[arg-type]
            sessions=SessionStore(cfg),
            session_limiter=TokenBucketLimiter(1000),
            ip_limiter=TokenBucketLimiter(1000),
            search_limiter=TokenBucketLimiter(1000),
            recognize_limiter=TokenBucketLimiter(1000),
            stream_limiter=TokenBucketLimiter(1000),
            byte_budget=ByteBudget(10**9),
            stream_concurrency=ConcurrencyGuard(4),
            started_at=time.time(),
        )
        app.state.services = services
        return TestClient(app)

    def test_allowed_origin_gets_cors_headers_and_no_403(self) -> None:
        client = self._client(allowed_origins=("https://music.example.org",))
        origin = {"Origin": "https://music.example.org"}
        response = client.get("/api/v1/genres", headers=origin)
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == "https://music.example.org"

    def test_preflight_for_allowed_origin(self) -> None:
        client = self._client(allowed_origins=("https://music.example.org",))
        response = client.options(
            "/api/v1/charts",
            headers={"Origin": "https://music.example.org", "Access-Control-Request-Method": "GET"},
        )
        assert response.status_code == 204
        assert response.headers["access-control-allow-origin"] == "https://music.example.org"

    def test_unlisted_origin_is_refused_by_both_layers(self) -> None:
        client = self._client(allowed_origins=("https://music.example.org",))
        headers = {"Origin": "https://evil.example"}
        response = client.get("/api/v1/genres", headers=headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "forbidden_origin"
        assert "access-control-allow-origin" not in response.headers
        preflight = client.options(
            "/api/v1/charts",
            headers={**headers, "Access-Control-Request-Method": "GET"},
        )
        assert preflight.status_code == 403

    def test_rejection_names_the_origin_for_diagnosis(self) -> None:
        client = self._client(allowed_origins=("https://music.example.org",))
        body = client.get("/api/v1/genres", headers={"Origin": "https://new-host.example"}).json()
        assert body["error"]["origin"] == "https://new-host.example"
        assert "ALLOWED_ORIGINS" in body["error"]["hint"]

    def test_pages_dev_and_vebox_are_in_default_allowed_origins(self) -> None:
        from src.core.config import DEFAULT_ALLOWED_ORIGINS, Settings
        from src.core.security import origin_allowed

        cfg = Settings(session_secret="s", environment="production", allowed_origins=DEFAULT_ALLOWED_ORIGINS)
        assert origin_allowed(cfg, "https://kyum.uz", None) is True
        assert origin_allowed(cfg, "https://www.kyum.uz", None) is True
        assert origin_allowed(cfg, "https://auralis.vebox.uz", None) is True
        assert origin_allowed(cfg, "https://auralis-client.pages.dev", None) is True
        assert origin_allowed(cfg, "https://abc123.auralis-client.pages.dev", None) is True
