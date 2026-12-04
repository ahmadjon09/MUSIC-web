"""Status monitoring: rolling 90-day uptime, latency, incidents, restart gaps."""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import pytest

os.environ.setdefault("SESSION_SECRET", "status-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.pg import Database  # noqa: E402
from src.services import status_store  # noqa: E402
from src.services.status_store import (  # noqa: E402
    COMPONENTS,
    DEGRADED,
    DOWN,
    OK,
    ProbeRunner,
    StatusStore,
    judge_day,
    percentile_from_histogram,
    uptime_percent,
)

DAY = 86400
T0 = datetime(2026, 11, 14, 12, 0, tzinfo=timezone.utc).timestamp()


class Clock:
    def __init__(self, now: float = T0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def make_store(db: Database, clock: Clock | None = None, retention: int = 90) -> tuple[StatusStore, Clock, Database]:
    clock = clock or Clock()
    settings = Settings(session_secret="x", status_retention_days=retention)
    return StatusStore(db, settings, clock=clock), clock, db


def component(snapshot: dict[str, Any], cid: str) -> dict[str, Any]:
    return next(c for c in snapshot["components"] if c["id"] == cid)


class TestJudgement:
    @pytest.mark.parametrize(
        ("checks", "degraded", "down", "expected"),
        [
            (0, 0, 0, "none"),
            (1000, 0, 0, "ok"),
            (1000, 9, 0, "ok"),  # under 1 % slow stays green
            (1000, 10, 0, "degraded"),
            (1000, 0, 1, "degraded"),  # any outage colours the day
            (1000, 0, 49, "degraded"),
            (1000, 0, 50, "down"),  # 5 % down is a bad day
            (10, 0, 10, "down"),
        ],
    )
    def test_day_colour(self, checks: int, degraded: int, down: int, expected: str) -> None:
        assert judge_day(checks, degraded, down) == expected

    def test_uptime_counts_degraded_as_up(self) -> None:
        assert uptime_percent(0, 0) is None
        assert uptime_percent(1000, 0) == 100.0
        assert uptime_percent(1000, 1) == 99.9
        assert uptime_percent(10_000, 7) == 99.93

    def test_percentile_from_histogram(self) -> None:
        hist = [0, 90, 10, 0, 0, 0, 0, 0]  # 90 samples <= 100 ms, 10 <= 200 ms
        assert percentile_from_histogram(hist, 0.5) == 100
        assert percentile_from_histogram(hist, 0.95) == 200
        assert percentile_from_histogram([0] * 8, 0.5) is None


class TestSnapshot:
    async def test_empty_store_says_collecting_data_without_inventing_numbers(self, db) -> None:
        store, _clock, _db = make_store(db)
        snap = await store.snapshot()
        assert snap["retention_days"] == 90
        assert snap["overall"] == {"state": "unknown", "message": "Collecting data", "uptime_90d": None}
        assert [c["id"] for c in snap["components"]] == [c.id for c in COMPONENTS]
        for comp in snap["components"]:
            assert len(comp["days"]) == 90
            assert all(cell["s"] == "none" and cell["u"] is None for cell in comp["days"])
            assert comp["uptime_90d"] is None and comp["state"] == "unknown"

    async def test_ninety_daily_cells_ending_today_with_real_numbers(self, db) -> None:
        store, clock, _db = make_store(db)
        for day in range(0, 10):
            clock.now = T0 - (9 - day) * DAY
            for i in range(20):
                await store.record("api", OK, 40 + i, at=clock.now + i * 60)
        # one blip on a day with 20 good checks: 1 of 21 down (4.8 %), under the 5 % line
        clock.now = T0 - 5 * DAY
        await store.record("api", DOWN, 0, "http_500", at=clock.now + 3600)
        # and one genuinely bad day: 3 of 23 down (13 %)
        clock.now = T0 - 3 * DAY
        for i in range(3):
            await store.record("api", DOWN, 0, "http_500", at=clock.now + 3600 + i * 60)
        clock.now = T0
        await store.record("api", OK, 55, at=T0)
        snap = await store.snapshot()
        api = component(snap, "api")
        assert len(api["days"]) == 90
        assert api["days"][-1]["d"] == "2026-11-14"
        assert api["days"][0]["d"] == "2026-08-17"  # 89 days earlier
        today = api["days"][-1]
        assert today["s"] == "ok" and today["u"] == 100.0
        blip = next(c for c in api["days"] if c["d"] == "2026-11-09")
        assert blip["s"] == "degraded" and blip["u"] == round(20 / 21 * 100, 3)
        bad = next(c for c in api["days"] if c["d"] == "2026-11-11")
        assert bad["s"] == "down" and bad["u"] == round(20 / 23 * 100, 3)
        assert api["days"][10]["s"] == "none"  # a day with no data stays grey
        checks = 10 * 20 + 1 + 3 + 1
        assert api["uptime_90d"] == round((checks - 4) / checks * 100, 3)
        assert api["state"] == "ok"
        assert api["latency_p50_ms"] is not None and api["latency_p95_ms"] >= api["latency_p50_ms"]
        assert api["endpoint"] == "/api/v1/healthz"

    async def test_overall_state_is_the_worst_current_component(self, db) -> None:
        store, clock, _db = make_store(db)
        await store.record("api", OK, 30, at=clock.now - 10)
        await store.record("search", DEGRADED, 900, "fallback", at=clock.now - 10)
        snap = await store.snapshot()
        assert snap["overall"]["state"] == DEGRADED
        assert snap["overall"]["message"] == "Some systems are running slowly"
        await store.record("accounts", DOWN, 0, "x", at=clock.now - 5)
        assert (await store.snapshot())["overall"]["message"] == "Some systems are unavailable"

    async def test_a_component_that_stopped_reporting_is_unknown_not_green(self, db) -> None:
        store, clock, _db = make_store(db)
        await store.record("api", OK, 30, at=clock.now - 3600)
        api = component(await store.snapshot(), "api")
        assert api["state"] == "unknown"

    async def test_payload_is_safe_to_publish(self, db) -> None:
        store, clock, _db = make_store(db)
        await store.record("search", DOWN, 0, "layout_drift_secret_code", at=clock.now - 5)
        blob = repr(await store.snapshot())
        assert "layout_drift_secret_code" not in blob  # probe codes stay in the database
        for leak in ("http://", "https://", ".example", "mp3"):
            assert leak not in blob

    async def test_hour_buckets_cover_the_last_24_hours(self, db) -> None:
        store, clock, _db = make_store(db)
        await store.record("api", OK, 100, at=clock.now - 60)
        await store.record("api", DOWN, 0, "x", at=clock.now - 2 * 3600)
        series = component(await store.snapshot(), "api")["latency_24h"]
        assert len(series) == 48
        assert series[-1][1] == 100  # the newest bucket holds the latest sample
        assert sum(1 for _t, ms in series if ms is not None) == 1  # a down sample has no latency


class TestIncidents:
    async def test_incident_opens_after_about_three_minutes_and_closes_on_recovery(self, db) -> None:
        store, clock, _db = make_store(db)
        interval = 60  # api
        for i in range(2):
            await store.record("api", DOWN, 0, "x", at=T0 + i * interval)
        assert (await store.snapshot())["incidents"] == []  # a blip is not an incident
        await store.record("api", DOWN, 0, "x", at=T0 + 2 * interval)
        clock.now = T0 + 2 * interval
        incidents = (await store.snapshot())["incidents"]
        assert len(incidents) == 1
        assert incidents[0]["severity"] == "major" and incidents[0]["resolved_at"] is None
        assert incidents[0]["title"] == "API gateway is unavailable"
        # one good check is not a recovery; two are
        await store.record("api", OK, 30, at=T0 + 3 * interval)
        assert (await store.snapshot())["incidents"][0]["resolved_at"] is None
        await store.record("api", OK, 30, at=T0 + 4 * interval)
        clock.now = T0 + 4 * interval
        assert (await store.snapshot())["incidents"][0]["resolved_at"] == T0 + 4 * interval

    async def test_slow_service_is_a_minor_incident(self, db) -> None:
        store, clock, _db = make_store(db)
        for i in range(3):
            await store.record("accounts", DEGRADED, 900, "slow", at=T0 + i * 60)
        clock.now = T0 + 120
        incident = (await store.snapshot())["incidents"][0]
        assert incident["severity"] == "minor" and "slowly" in incident["title"]

    async def test_open_incident_survives_a_restart(self, db) -> None:
        store, clock, db = make_store(db)
        for i in range(3):
            await store.record("api", DOWN, 0, "x", at=T0 + i * 60)
        reborn = StatusStore(db, Settings(session_secret="x"), clock=clock)
        await reborn.record("api", OK, 20, at=T0 + 300)
        await reborn.record("api", OK, 20, at=T0 + 360)
        clock.now = T0 + 360
        incidents = (await reborn.snapshot())["incidents"]
        assert len(incidents) == 1 and incidents[0]["resolved_at"] is not None


class TestRestartGaps:
    async def test_a_short_gap_is_booked_as_downtime(self, db) -> None:
        store, clock, _db = make_store(db)
        await store.record("api", OK, 30, at=T0)
        clock.now = T0 + 300  # five minutes of silence: a deploy or a crash
        booked = await store.book_gap(["api"])
        assert booked == 4
        day = component(await store.snapshot(), "api")["days"][-1]
        assert day["u"] < 100

    async def test_a_long_gap_is_monitor_offline_not_an_outage(self, db) -> None:
        store, clock, _db = make_store(db)
        await store.record("api", OK, 30, at=T0)
        clock.now = T0 + 3 * 3600  # a sleeping free-tier Space
        assert await store.book_gap(["api"]) == 0
        assert component(await store.snapshot(), "api")["days"][-1]["u"] == 100.0

    async def test_no_history_books_nothing(self, db) -> None:
        store, _clock, _db = make_store(db)
        assert await store.book_gap(["api"]) == 0


class TestRetention:
    async def test_rolling_window_drops_the_old_and_keeps_the_new(self, db) -> None:
        store, clock, db = make_store(db)
        for age_days in (200, 95, 89, 1):
            await store.record("api", OK, 30, at=T0 - age_days * DAY)
        await store.prune()
        rows = await db.read(lambda c: [r["day"] for r in c.execute("SELECT day FROM status_daily ORDER BY day")])
        assert len(rows) == 2  # 89 and 1 days old survive; 95 and 200 do not
        raw = await db.read(lambda c: c.execute("SELECT COUNT(*) AS n FROM status_probe").fetchone()["n"])
        assert raw == 1  # raw samples keep 48 hours: only the 1-day-old one remains
        assert component(await store.snapshot(), "api")["uptime_90d"] == 100.0

    async def test_raw_samples_are_kept_for_two_days(self, db) -> None:
        store, clock, db = make_store(db)
        await store.record("api", OK, 30, at=T0 - 47 * 3600)
        await store.record("api", OK, 30, at=T0 - 49 * 3600)
        await store.prune()
        assert await db.read(lambda c: c.execute("SELECT COUNT(*) AS n FROM status_probe").fetchone()["n"]) == 1

    async def test_unknown_components_and_states_are_ignored(self, db) -> None:
        store, _clock, db = make_store(db)
        await store.record("nope", OK, 1)
        await store.record("api", "weird", 1)
        assert await db.read(lambda c: c.execute("SELECT COUNT(*) AS n FROM status_probe").fetchone()["n"]) == 0


class TestProbeRunner:
    async def test_runs_each_probe_on_its_own_interval(self, db) -> None:
        store, _clock, _db = make_store(db)
        calls: dict[str, int] = {"api": 0, "search": 0}

        async def api() -> tuple[str, float, str]:
            calls["api"] += 1
            return OK, 12.0, ""

        async def search() -> tuple[str, float, str]:
            calls["search"] += 1
            return DEGRADED, 800.0, "fallback"

        runner = ProbeRunner(store, {"api": api, "search": search})
        assert await runner.run_due(now=1000.0) == 2
        assert await runner.run_due(now=1030.0) == 0  # neither is due yet
        assert await runner.run_due(now=1061.0) == 1  # api (60 s) is, search (300 s) is not
        assert await runner.run_due(now=1301.0) == 2
        assert calls == {"api": 3, "search": 2}

    async def test_a_crashing_or_hanging_probe_is_an_outage_sample_not_a_crash(self, monkeypatch: pytest.MonkeyPatch, db) -> None:
        store, clock, _db = make_store(db)

        async def boom() -> tuple[str, float, str]:
            raise RuntimeError("secret internals")

        async def hang() -> tuple[str, float, str]:
            await asyncio.sleep(10)
            return OK, 1.0, ""

        monkeypatch.setattr(asyncio, "wait_for", _fast_wait_for(asyncio.wait_for))
        runner = ProbeRunner(store, {"api": boom, "search": hang})
        await runner.run_due(now=1.0, force=True)
        snap = await store.snapshot()
        assert component(snap, "api")["state"] == DOWN
        assert component(snap, "search")["state"] == DOWN
        assert "secret internals" not in repr(snap)

    async def test_the_loop_starts_and_stops_cleanly(self, db) -> None:
        store, _clock, _db = make_store(db)
        seen: list[str] = []

        async def api() -> tuple[str, float, str]:
            seen.append("api")
            return OK, 5.0, ""

        runner = ProbeRunner(store, {"api": api}, tick=0.01)
        runner.start()
        await asyncio.sleep(0.15)
        await runner.stop()
        assert seen  # it ran at least once
        runner.start()
        await runner.stop()


def _fast_wait_for(real: Any) -> Any:
    """Make the 25 s probe timeout 0.2 s so the hang case runs quickly."""

    async def wrapper(awaitable: Any, timeout: float | None = None) -> Any:
        return await real(awaitable, timeout=0.2 if timeout == 25 else timeout)

    return wrapper


def test_module_exposes_ninety_day_default() -> None:
    assert Settings(session_secret="x").status_retention_days == 90
    assert status_store.RAW_RETENTION_SECONDS == 48 * 3600
    assert (datetime.now(timezone.utc) - timedelta(days=90)).year >= 2026
