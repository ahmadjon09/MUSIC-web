"""What reaches the container log, and what the catalogue client does when its source is down.

Public Spaces expose their logs, so a stray site name in an exception message is as
visible as one in a page. And a source outage must cost every request microseconds,
not another blocking attempt.
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import sys

import pytest

os.environ.setdefault("SESSION_SECRET", "hygiene-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.endpoints import endpoint, redaction_terms  # noqa: E402
from src.core import libraries  # noqa: E402
from src.core.errors import UpstreamError  # noqa: E402
from src.core.logging import HumanFormatter, JsonFormatter, redact, safe_reason  # noqa: E402
from src.services import discovery as discovery_module  # noqa: E402
from src.services.discovery import DiscoveryClient, _SilentLogger  # noqa: E402


def terms() -> frozenset[str]:
    return redaction_terms()


class TestRedaction:
    def test_terms_come_from_the_table_so_no_name_is_hardcoded_elsewhere(self) -> None:
        found = terms()
        assert len(found) >= 3 and all(len(t) >= 4 for t in found)
        for generic in ("https", "www", "api", "cdn", "media", "search"):
            assert generic not in found

    def test_every_configured_host_label_is_masked(self) -> None:
        from urllib.parse import urlsplit

        for name in ("PRIMARY_SOURCE_URL", "DISCOVERY_API_BASE", "LYRICS_API_BASE", "ART_LOOKUP_URL", "ART_LOOKUP_ALT_URL"):
            host = urlsplit(endpoint(name).replace("{query}", "")).hostname or ""
            assert host and host not in redact(f"failed to reach {host} just now")
            assert host not in redact(f"[{host}:search] Unable to download")

    def test_urls_are_removed_wholesale(self) -> None:
        out = redact("GET https://cdn.other.example/f/ab12/song_(x).mp3?token=abc&x=1 returned 403 and ftp://h/x")
        assert "other.example" not in out and "token" not in out and "<url>" in out and "403" in out

    def test_extractor_tags_and_module_paths_are_masked(self) -> None:
        word = sorted(terms(), key=len)[-1]
        text = f'ERROR: [{word}:search] Unable to download webpage\n  File "extractors/{word}.py", line 9'
        out = redact(text)
        assert word not in out.lower() and "Unable to download webpage" in out

    def test_addresses_with_parentheses_do_not_leave_their_query_string_behind(self) -> None:
        for url in (
            "https://media.example.test/f/9/Artist_-_Song_(live).mp3?token=SECRET&e=1",
            "https://media.example.test/a_(b)_(c).mp3?sig=SECRET",
        ):
            out = redact(f"fetch failed for {url} after 2 tries")
            assert "SECRET" not in out and "media.example.test" not in out and ".mp3" not in out
            assert out.endswith("after 2 tries")

    def test_ordinary_text_is_left_alone_and_redaction_is_idempotent(self) -> None:
        text = "search q=rayhon n=12 ms=41.5 track=p0123456789abcdef"
        assert redact(text) == text
        dirty = redact("see https://x.example/a")
        assert redact(dirty) == dirty
        assert redact("") == ""

    def _record(self, message: str, **extra: object) -> logging.LogRecord:
        record = logging.LogRecord("t", logging.WARNING, __file__, 1, message, (), None)
        record.extra_fields = extra  # type: ignore[attr-defined]
        return record

    def test_both_formatters_redact_message_fields_and_tracebacks(self) -> None:
        word = sorted(terms(), key=len)[-1]
        try:
            raise RuntimeError(f"{word} refused https://host.example/a")
        except RuntimeError:
            exc_info = sys.exc_info()
        record = self._record(f"upstream {word} slow", reason=f"{word} https://host.example/z", count=3)
        record.exc_info = exc_info
        line = JsonFormatter().format(record)
        payload = json.loads(line)
        assert word not in line.lower() and "host.example" not in line
        assert payload["count"] == 3  # non-strings pass through untouched
        human = HumanFormatter().format(self._record(f"upstream {word}", reason=f"{word} https://host.example/z"))
        assert word not in human.lower() and "host.example" not in human

    def test_safe_reason_keeps_the_class_and_status_and_nothing_else(self) -> None:
        word = sorted(terms(), key=len)[-1]

        class DownloadError(Exception):
            pass

        assert safe_reason(DownloadError(f"[{word}] 123: HTTP Error 403: Forbidden (url https://h.example/x)")) == "DownloadError 403"
        assert safe_reason(ValueError("no status here")) == "ValueError"
        assert safe_reason(TimeoutError()) == "TimeoutError"
        assert "h.example" not in safe_reason(DownloadError("https://h.example/x 503"))


class TestExtractorStaysQuiet:
    def test_the_silent_logger_swallows_every_level(self, capsys: pytest.CaptureFixture[str]) -> None:
        logger = _SilentLogger()
        for level in (logger.debug, logger.info, logger.warning, logger.error):
            level("ERROR: [site:search] Unable to download webpage https://h.example/x")
        out = capsys.readouterr()
        assert out.out == "" and out.err == ""

    def test_extractor_runs_get_that_logger(self) -> None:
        import inspect

        source = inspect.getsource(discovery_module)
        assert source.count('"logger": _SILENT') >= 2  # the key bootstrap and the stream fallback

    def test_a_real_extractor_with_the_silent_logger_prints_nothing(self, capsys: pytest.CaptureFixture[str]) -> None:
        try:
            extractor = libraries.extractor()
        except ImportError:
            pytest.skip("the extractor library is not installed")
        ydl = extractor.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True, "logger": discovery_module._SILENT, "socket_timeout": 2})
        with pytest.raises(Exception):  # no network here, or a bad address: either way it raises
            ydl.extract_info("http://127.0.0.1:9/nothing", download=False)
        out = capsys.readouterr()
        assert out.out == "" and out.err == ""


class FlakyBootstrap(DiscoveryClient):
    """A discovery client whose key bootstrap is scripted."""

    def __init__(self, outcomes: list[object]) -> None:
        super().__init__(Settings(session_secret="x"))
        self.outcomes = outcomes
        self.attempts = 0

    async def _bootstrap_client_id(self) -> str:
        self.attempts += 1
        await asyncio.sleep(0.01)
        outcome = self.outcomes.pop(0) if self.outcomes else "key-final"
        if isinstance(outcome, Exception):
            raise outcome
        return str(outcome)


class TestBootstrapBackoff:
    async def test_one_failure_answers_the_whole_stampede_without_more_attempts(self) -> None:
        client = FlakyBootstrap([UpstreamError("down")] * 50)
        results = await asyncio.gather(*(client.client_id() for _ in range(40)), return_exceptions=True)
        assert all(isinstance(r, UpstreamError) for r in results)
        assert client.attempts == 1  # forty requests, one blocking attempt

    async def test_requests_during_the_cooldown_fail_instantly(self) -> None:
        client = FlakyBootstrap([UpstreamError("down")])
        with pytest.raises(UpstreamError):
            await client.client_id()
        started = asyncio.get_running_loop().time()
        for _ in range(100):
            with pytest.raises(UpstreamError):
                await client.client_id()
        assert asyncio.get_running_loop().time() - started < 0.05
        assert client.attempts == 1

    async def test_after_the_cooldown_it_tries_again_and_recovers(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(discovery_module, "BOOTSTRAP_COOLDOWN", 0.05)
        client = FlakyBootstrap([UpstreamError("down"), "key-two"])
        with pytest.raises(UpstreamError):
            await client.client_id()
        await asyncio.sleep(0.08)
        assert await client.client_id() == "key-two"
        assert client.attempts == 2
        assert await client.client_id() == "key-two" and client.attempts == 2  # cached from now on

    async def test_forced_refreshes_are_coalesced(self) -> None:
        client = FlakyBootstrap(["key-one", "key-two", "key-three"])
        assert await client.client_id() == "key-one"
        # a burst of requests all hit an auth refusal and all ask for a new key
        keys = await asyncio.gather(*(client.client_id(force=True) for _ in range(10)))
        assert client.attempts <= 2  # not ten
        assert set(keys) <= {"key-one", "key-two"}

    async def test_a_failed_refresh_keeps_the_old_key_for_callers_that_can_still_use_it(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(discovery_module, "REFRESH_MIN_GAP", 0.0)
        client = FlakyBootstrap(["key-one", UpstreamError("down")])
        assert await client.client_id() == "key-one"
        with pytest.raises(UpstreamError):
            await client.client_id(force=True)
        assert await client.client_id() == "key-one"  # a plain read still serves the cached key


def test_io_stub_is_not_needed() -> None:
    assert io.StringIO().getvalue() == ""


class TestErrorHandlersAndProbesLogErrors:
    def test_error_handlers_log_unhandled_and_5xx_domain_errors(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from src.core.errors import UpstreamError, register_error_handlers

        app = FastAPI()
        register_error_handlers(app)

        @app.get("/boom")
        async def boom() -> dict[str, str]:
            raise RuntimeError("secret https://example.invalid/token failure")

        @app.get("/upstream")
        async def upstream() -> dict[str, str]:
            raise UpstreamError("The catalogue is temporarily unavailable.")

        client = TestClient(app, raise_server_exceptions=False)
        with caplog.at_level("WARNING", logger="auralis.errors"):
            r1 = client.get("/boom")
            r2 = client.get("/upstream")
        assert r1.status_code == 500
        assert r2.status_code == 502
        messages = [rec.message for rec in caplog.records]
        assert "unhandled exception" in messages
        assert "api error" in messages

    def test_safe_primary_error_exposes_http_404_safely(self) -> None:
        from src.api.routes_system import _safe_primary_error

        assert _safe_primary_error("http_404") == "http_404"
        assert _safe_primary_error("geo_blocked") == "geo_blocked"
        assert _safe_primary_error("http_503") == "http_503"
        assert _safe_primary_error("https://secret.example/x") == "unavailable"

    async def test_probe_runner_logs_degraded_and_recovery(
        self, tmp_path, caplog: pytest.LogCaptureFixture
    ) -> None:
        from src.core.db import Database
        from src.services.status_store import DEGRADED, OK, ProbeRunner, StatusStore

        db = Database(str(tmp_path / "status.db"))
        store = StatusStore(db)
        states = [(DEGRADED, 120.0, "http_404"), (OK, 35.0, "")]

        async def probe() -> tuple[str, float, str]:
            return states.pop(0)

        runner = ProbeRunner(store, {"search": probe})
        with caplog.at_level("INFO", logger="auralis.status"):
            await runner._one("search")
            await runner._one("search")
        msgs = [rec.message for rec in caplog.records]
        assert "status probe failed" in msgs
        assert "status probe recovered" in msgs
        db.close()

