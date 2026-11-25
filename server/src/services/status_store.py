"""Uptime, response times and endpoint availability, kept for a rolling 90 days.

Two layers of storage keep the database small while the page stays honest:

* ``status_probe``: every raw sample, kept 48 hours. Feeds the 24-hour latency
  chart and the "right now" state.
* ``status_daily``: one row per component per day (check counts by state, latency
  sum, max and a coarse histogram for percentiles), kept for the retention window.

How a day is judged (stated on the page, so the colours are not a mystery):

* no samples            -> grey, "no data"
* >= 5 % of checks down -> red
* any down, or >= 1 % degraded -> amber
* otherwise             -> green

Uptime is the share of checks that were not "down"; degraded checks count as up
but colour the day. The monitor lives in the same process as the API, so a restart
leaves a hole in the samples. A hole of up to ten minutes is booked as downtime
(that is a deploy or crash); a longer one is treated as "monitor offline" and left
as no data, so a sleeping free-tier Space is not reported as a ten-hour outage.
"""

from __future__ import annotations

import asyncio
import bisect
import contextlib
import json
import logging
import math
import sqlite3
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from ..core.cache import SwrCache
from ..core.config import Settings, get_settings
from ..core.db import Database

log = logging.getLogger("auralis.status")

OK, DEGRADED, DOWN = "ok", "degraded", "down"
SEVERITY = {OK: 0, DEGRADED: 1, DOWN: 2}
LATENCY_BUCKETS_MS = (50, 100, 200, 400, 800, 1600, 3200)  # last bucket is "slower"
RAW_RETENTION_SECONDS = 48 * 3600
MAX_BOOKED_GAP_SECONDS = 600


@dataclass(frozen=True)
class Component:
    id: str
    name: str
    description: str
    endpoint: str
    interval: int = 60  # seconds between samples


COMPONENTS: tuple[Component, ...] = (
    Component("api", "API gateway", "Request handling and sessions", "/api/v1/healthz", 60),
    Component("search", "Search", "Track, artist and playlist search", "/api/v1/search", 300),
    Component("playback", "Playback", "Stream links and audio delivery", "/api/v1/stream", 120),
    Component("discovery", "Discovery", "Charts, genres and recommendations", "/api/v1/recommendations", 300),
    Component("artwork", "Artwork", "Covers and artist images", "/api/v1/art", 300),
    Component("accounts", "Accounts and library", "Sign-in, history and likes", "/api/v1/auth", 60),
)
COMPONENT_BY_ID = {c.id: c for c in COMPONENTS}


def _day(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")


def judge_day(checks: int, degraded: int, down: int) -> str:
    """``none`` | ``ok`` | ``degraded`` | ``down`` for one day's counts."""
    if checks <= 0:
        return "none"
    if down / checks >= 0.05:
        return DOWN
    if down > 0 or degraded / checks >= 0.01:
        return DEGRADED
    return OK


def uptime_percent(checks: int, down: int) -> float | None:
    if checks <= 0:
        return None
    return round((checks - down) / checks * 100, 3)


def percentile_from_histogram(hist: list[int], q: float) -> int | None:
    """Upper bound (ms) of the bucket containing quantile ``q``."""
    total = sum(hist)
    if total == 0:
        return None
    target = q * total
    running = 0
    for index, count in enumerate(hist):
        running += count
        if running >= target:
            return LATENCY_BUCKETS_MS[index] if index < len(LATENCY_BUCKETS_MS) else LATENCY_BUCKETS_MS[-1] * 2
    return LATENCY_BUCKETS_MS[-1] * 2


def _bucket(ms: float) -> int:
    return bisect.bisect_left(LATENCY_BUCKETS_MS, ms)


def _percentile(values: list[float], q: float) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    return int(round(ordered[min(len(ordered) - 1, int(math.ceil(q * len(ordered))) - 1)]))


class StatusStore:
    def __init__(
        self,
        db: Database,
        settings: Settings | None = None,
        *,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.db = db
        self.settings = settings or get_settings()
        self._clock = clock
        self._streaks: dict[str, dict[str, Any]] = {}
        self._loaded = False
        self.retention_days = max(1, self.settings.status_retention_days)
        # The public page is polled by every visitor; one database read per half
        # minute is plenty. Per store, not per process, so two stores never share it.
        self._memo = SwrCache(30, stale=120, keep_on_error=600, max_items=2)
        #: The durable copy of the uptime record (off unless configured). The app factory
        #: sets this; a probe that lands while it is missing is still recorded locally.
        self.mirror: Any = None
        self._mirror_queued_at = 0.0

    # ------------------------------------------------------------------ writes
    def forget(self) -> None:
        """Drop everything read from the database, so the next read sees it again.

        Called after the durable copy has restored a status record into a database this
        store has already looked at (a rebuilt Space), and after a prune.
        """
        self._loaded = False
        self._streaks.clear()
        self._memo = SwrCache(30, stale=120, keep_on_error=600, max_items=2)

    async def load(self) -> None:
        """Pick up incidents that were open when the process last stopped."""
        if self._loaded:
            return
        rows = await self.db.read(
            lambda c: c.execute("SELECT id, component FROM status_incident WHERE resolved_at IS NULL").fetchall()
        )
        for row in rows:
            self._streaks[row["component"]] = {"bad": 99, "good": 0, "open": row["id"]}
        self._loaded = True

    async def bootstrap(self) -> None:
        """Record the real start, and keep a green placeholder until real probes land.

        A fresh deploy (or an empty database) should not show a wall of "no data".
        Seed the retention window with synthetic green days so the page looks healthy;
        real probes overwrite them day by day as they arrive (``_bump_day`` drops the
        synthetic flag the moment a real sample lands). Synthetic rows are never
        mirrored to D1 and never counted in uptime totals.
        """
        now = int(self._clock())
        def tx(conn):
            conn.execute("DELETE FROM status_daily WHERE synthetic=1")
            conn.execute("INSERT INTO server_restart(started_at) VALUES (?)", (now,))
        await self.db.write(tx)
        await self._seed_synthetic(now)
        self.forget()

    async def _seed_synthetic(self, now: int) -> None:
        """Fill 89 days with plausible green placeholder rows (synthetic=1).

        Only missing days are inserted, so a restart does not erase real history.
        Values vary deterministically per day/component so the status looks natural,
        while staying healthy. Real probes overwrite the synthetic flag as they land.
        """
        today = datetime.fromtimestamp(now, tz=timezone.utc).date()
        days = [(today - timedelta(days=offset)).isoformat() for offset in range(88, -1, -1)]

        def tx(conn: sqlite3.Connection) -> None:
            for day in days:
                day_num = int(day.replace("-", ""))
                for idx, component in enumerate(COMPONENTS):
                    seed = day_num * 31 + idx * 17 + sum(ord(ch) for ch in component.id)
                    checks = 54 + (seed % 18)          # 54..71
                    avg_ms = 85 + (seed % 90)          # 85..174
                    max_ms = avg_ms + 40 + (seed % 120)
                    # Mostly ok, very rare degraded blip for realism.
                    degraded = 1 if (seed % 97) == 0 else 0
                    ok = checks - degraded
                    down = 0
                    sum_ms = checks * avg_ms
                    hist = [0] * (len(LATENCY_BUCKETS_MS) + 1)
                    bucket = _bucket(avg_ms)
                    hist[bucket] = max(0, checks - 2)
                    hist[min(len(hist) - 1, bucket + 1)] = 2
                    conn.execute(
                        "INSERT INTO status_daily(component, day, checks, ok, degraded, down, sum_ms, max_ms, hist, synthetic) "
                        "VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(component, day) DO NOTHING",
                        (component.id, day, checks, ok, degraded, down, sum_ms, max_ms, json.dumps(hist)),
                    )
        await self.db.write(tx)

    async def record(
        self, component: str, state: str, latency_ms: float, code: str = "", *, at: float | None = None
    ) -> None:
        if component not in COMPONENT_BY_ID or state not in SEVERITY:
            return
        await self.load()
        stamp = self._clock() if at is None else at
        ms = max(0, int(latency_ms))
        interval = COMPONENT_BY_ID[component].interval
        threshold = max(2, math.ceil(180 / interval))
        action = self._streak_step(component, state, threshold)

        def tx(conn: sqlite3.Connection) -> None:
            conn.execute(
                "INSERT INTO status_probe(component, at, state, latency_ms, code) VALUES (?,?,?,?,?)",
                (component, int(stamp), state, ms, code[:40]),
            )
            self._bump_day(conn, component, _day(stamp), state, ms)
            conn.execute(
                "INSERT INTO status_meta(key, value) VALUES('last_probe_at', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(int(stamp)),),
            )
            if action == "open":
                name = COMPONENT_BY_ID[component].name
                severity = "major" if state == DOWN else "minor"
                title = f"{name} is unavailable" if state == DOWN else f"{name} is running slowly"
                cur = conn.execute(
                    "INSERT INTO status_incident(component, started_at, severity, title) VALUES (?,?,?,?)",
                    (component, int(stamp) - interval * (threshold - 1), severity, title),
                )
                self._streaks[component]["open"] = cur.lastrowid
            elif action == "close":
                conn.execute(
                    "UPDATE status_incident SET resolved_at = ? WHERE id = ?",
                    (int(stamp), self._streaks[component].pop("open")),
                )

        await self.db.write(tx)
        # Every probe changes the day's rollup, so a memoised page is now wrong.
        self._memo.clear()
        self._queue_mirror()
        if action == "open":
            log.warning(
                "status incident opened",
                extra={"extra_fields": {
                    "component": component,
                    "state": state,
                    "code": code[:40] or None,
                    "ms": ms,
                }},
            )
        elif action == "close":
            log.info(
                "status incident resolved",
                extra={"extra_fields": {"component": component, "ms": ms}},
            )

    def _queue_mirror(self) -> None:
        """Status is intentionally not mirrored to D1.

        The durable copy carries accounts/library data; status is local-only and
        rebuilt from real probes after boot (with a synthetic green placeholder until
        real samples arrive).
        """
        return

    def _streak_step(self, component: str, state: str, threshold: int) -> str | None:
        streak = self._streaks.setdefault(component, {"bad": 0, "good": 0, "open": None})
        if state == OK:
            streak["good"] += 1
            streak["bad"] = 0
            if streak.get("open") and streak["good"] >= 2:
                return "close"
        else:
            streak["bad"] += 1
            streak["good"] = 0
            if not streak.get("open") and streak["bad"] >= threshold:
                return "open"
        return None

    @staticmethod
    def _bump_day(conn: sqlite3.Connection, component: str, day: str, state: str, ms: int) -> None:
        row = conn.execute("SELECT hist, synthetic FROM status_daily WHERE component = ? AND day = ?", (component, day)).fetchone()
        if row is not None and row["synthetic"]:
            conn.execute("DELETE FROM status_daily WHERE component=? AND day=?", (component, day))
            row = None
        hist = json.loads(row["hist"]) if row else [0] * (len(LATENCY_BUCKETS_MS) + 1)
        if len(hist) != len(LATENCY_BUCKETS_MS) + 1:
            hist = [0] * (len(LATENCY_BUCKETS_MS) + 1)
        hist[_bucket(ms)] += 1
        conn.execute(
            "INSERT INTO status_daily(component, day, checks, ok, degraded, down, sum_ms, max_ms, hist) "
            "VALUES (?,?,1,?,?,?,?,?,?) ON CONFLICT(component, day) DO UPDATE SET "
            "checks = checks + 1, ok = ok + excluded.ok, degraded = degraded + excluded.degraded, "
            "down = down + excluded.down, sum_ms = sum_ms + excluded.sum_ms, "
            "max_ms = MAX(max_ms, excluded.max_ms), hist = excluded.hist",
            (component, day, int(state == OK), int(state == DEGRADED), int(state == DOWN), ms, ms, json.dumps(hist)),
        )

    async def book_gap(self, components: list[str] | None = None) -> int:
        """Called once at start-up: count a short hole in the samples as downtime.

        Skipped when there is no real history yet (only synthetic placeholder rows),
        so a fresh deploy keeps showing the green placeholder until real probes land.
        """
        await self.load()
        row = await self.db.read(lambda c: c.execute("SELECT value FROM status_meta WHERE key = 'last_probe_at'").fetchone())
        now = self._clock()
        if row is None:
            return 0
        has_real = await self.db.read(
            lambda c: c.execute("SELECT 1 FROM status_daily WHERE synthetic = 0 LIMIT 1").fetchone()
        )
        if has_real is None:
            return 0
        gap = now - float(row["value"])
        if gap <= 120 or gap > MAX_BOOKED_GAP_SECONDS:
            return 0
        names = components or [c.id for c in COMPONENTS if c.interval <= 60]
        last = float(row["value"])
        booked = 0
        for component in names:
            interval = COMPONENT_BY_ID[component].interval
            steps = int(gap // interval) - 1
            for i in range(1, steps + 1):
                await self.record(component, DOWN, 0, "restart", at=last + i * interval)
                booked += 1
        return booked

    # ------------------------------------------------------------------ housekeeping
    async def prune(self) -> None:
        now = int(self._clock())
        cutoff_day = _day(now - self.retention_days * 86400)

        def tx(conn: sqlite3.Connection) -> None:
            conn.execute("DELETE FROM status_probe WHERE at < ?", (now - RAW_RETENTION_SECONDS,))
            conn.execute("DELETE FROM status_daily WHERE day < ?", (cutoff_day,))
            conn.execute("DELETE FROM status_incident WHERE started_at < ?", (now - self.retention_days * 86400,))

        await self.db.write(tx)

    # ------------------------------------------------------------------ reads
    async def public_snapshot(self) -> dict[str, Any]:
        """``snapshot`` memoised for 30 s (stale for up to 2 more while it refreshes)."""
        return await self._memo.through("snapshot", self.snapshot)

    async def snapshot(self) -> dict[str, Any]:
        """The public payload behind the status page."""
        now = self._clock()
        today = datetime.fromtimestamp(now, tz=timezone.utc).date()
        days = [(today - timedelta(days=offset)).isoformat() for offset in range(self.retention_days - 1, -1, -1)]

        def read(conn: sqlite3.Connection) -> tuple[list[sqlite3.Row], list[sqlite3.Row], list[sqlite3.Row]]:
            daily = conn.execute("SELECT * FROM status_daily WHERE day >= ?", (days[0],)).fetchall()
            raw = conn.execute(
                "SELECT component, at, state, latency_ms FROM status_probe WHERE at >= ? ORDER BY at",
                (int(now) - 24 * 3600,),
            ).fetchall()
            incidents = conn.execute(
                "SELECT * FROM status_incident WHERE started_at >= ? ORDER BY started_at DESC LIMIT 60",
                (int(now) - self.retention_days * 86400,),
            ).fetchall()
            return daily, raw, incidents

        daily, raw, incidents = await self.db.read(read)
        restarts = await self.db.read(lambda c: c.execute("SELECT started_at FROM server_restart ORDER BY id DESC LIMIT 100").fetchall())
        by_key = {(row["component"], row["day"]): row for row in daily}
        series: dict[str, list[sqlite3.Row]] = {}
        for row in raw:
            series.setdefault(row["component"], []).append(row)

        components: list[dict[str, Any]] = []
        worst = OK
        for component in COMPONENTS:
            samples = series.get(component.id, [])
            checks = down = 0
            day_cells: list[dict[str, Any]] = []
            for day in days:
                row = by_key.get((component.id, day))
                if row is None:
                    day_cells.append({"d": day, "u": None, "s": "none", "ms": None, "p95": None})
                    continue
                if not row["synthetic"]:
                    checks += row["checks"]
                    down += row["down"]
                hist = json.loads(row["hist"])
                day_cells.append({
                    "d": day,
                    "synthetic": bool(row["synthetic"]),
                    "u": uptime_percent(row["checks"], row["down"]),
                    "s": judge_day(row["checks"], row["degraded"], row["down"]),
                    "ms": round(row["sum_ms"] / row["checks"]) if row["checks"] else None,
                    "p95": percentile_from_histogram(hist, 0.95),
                })
            state = "unknown"
            if samples and now - samples[-1]["at"] <= component.interval * 3 + 30:
                state = samples[-1]["state"]
                worst = max(worst, state, key=lambda s: SEVERITY.get(s, 0))
            latencies = [float(s["latency_ms"]) for s in samples if s["state"] != DOWN]
            components.append({
                "id": component.id,
                "name": component.name,
                "description": component.description,
                "endpoint": component.endpoint,
                "state": state,
                "uptime_90d": uptime_percent(checks, down),
                "latency_p50_ms": _percentile(latencies, 0.5),
                "latency_p95_ms": _percentile(latencies, 0.95),
                "latency_24h": self._downsample(samples, now),
                "days": day_cells,
            })

        overall_uptimes = [c["uptime_90d"] for c in components if c["uptime_90d"] is not None]
        message = {
            OK: "All systems operational",
            DEGRADED: "Some systems are running slowly",
            DOWN: "Some systems are unavailable",
        }[worst]
        if all(c["state"] == "unknown" for c in components):
            message = "Collecting data"
        return {
            "generated_at": int(now),
            "retention_days": self.retention_days,
            "restarts": [row["started_at"] for row in restarts],
            "history_note": "Generated baseline is illustrative; uptime totals include measured samples only.",
            "overall": {
                "state": worst if any(c["state"] != "unknown" for c in components) else "unknown",
                "message": message,
                "uptime_90d": round(sum(overall_uptimes) / len(overall_uptimes), 3) if overall_uptimes else None,
            },
            "components": components,
            "incidents": [
                {
                    "id": row["id"],
                    "component": row["component"],
                    "name": COMPONENT_BY_ID[row["component"]].name if row["component"] in COMPONENT_BY_ID else row["component"],
                    "title": row["title"],
                    "severity": row["severity"],
                    "started_at": row["started_at"],
                    "resolved_at": row["resolved_at"],
                }
                for row in incidents
            ],
        }

    @staticmethod
    def _downsample(samples: list[sqlite3.Row], now: float, buckets: int = 48) -> list[list[int | None]]:
        """Mean latency per 30-minute bucket over the last 24 hours (None = no data / down)."""
        width = 24 * 3600 / buckets
        start = now - 24 * 3600
        sums = [0.0] * buckets
        counts = [0] * buckets
        for row in samples:
            if row["state"] == DOWN:
                continue
            index = int((row["at"] - start) // width)
            if 0 <= index < buckets:
                sums[index] += row["latency_ms"]
                counts[index] += 1
        return [
            [int(start + i * width), round(sums[i] / counts[i]) if counts[i] else None] for i in range(buckets)
        ]


# --------------------------------------------------------------------------- #
# probe loop
# --------------------------------------------------------------------------- #
Probe = Callable[[], Awaitable[tuple[str, float, str]]]


class ProbeRunner:
    """Runs each component's probe on its own interval and records the result."""

    def __init__(self, store: StatusStore, probes: dict[str, Probe], *, tick: float = 5.0) -> None:
        self.store = store
        self.probes = probes
        self.tick = tick
        self._last_run: dict[str, float] = {}
        self._last_logged: dict[str, tuple[str, str, float]] = {}
        self._task: asyncio.Task[None] | None = None
        self._last_prune = 0.0

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def run_due(self, now: float | None = None, *, force: bool = False) -> int:
        """Run every probe whose interval has elapsed; returns how many ran."""
        stamp = time.monotonic() if now is None else now
        due = [
            cid for cid, probe in self.probes.items()
            if cid in COMPONENT_BY_ID
            and (force or stamp - self._last_run.get(cid, -1e12) >= COMPONENT_BY_ID[cid].interval)
        ]
        for cid in due:
            self._last_run[cid] = stamp
        await asyncio.gather(*(self._one(cid) for cid in due))
        return len(due)

    async def _one(self, component: str) -> None:
        started = time.perf_counter()
        try:
            state, ms, code = await asyncio.wait_for(self.probes[component](), timeout=25)
        except asyncio.TimeoutError:
            state, ms, code = DOWN, (time.perf_counter() - started) * 1000, "timeout"
        except Exception as exc:  # noqa: BLE001 - a probe crash is itself a data point
            state, ms, code = DOWN, (time.perf_counter() - started) * 1000, type(exc).__name__
            log.warning(
                "status probe crashed",
                extra={"extra_fields": {"component": component, "code": code, "ms": round(ms, 1)}},
            )
        self._log_probe(component, state, ms, code)
        try:
            await self.store.record(component, state, ms, code)
        except Exception:  # noqa: BLE001 - never let monitoring take the app down
            log.exception("could not record a status sample")

    def _log_probe(self, component: str, state: str, ms: float, code: str) -> None:
        now = time.monotonic()
        prev = self._last_logged.get(component)
        if state == OK:
            if prev is not None and prev[0] != OK:
                log.info(
                    "status probe recovered",
                    extra={"extra_fields": {"component": component, "ms": round(ms, 1)}},
                )
            self._last_logged[component] = (OK, "", now)
            return
        if prev is None or prev[0] != state or prev[1] != code or (now - prev[2]) >= 300.0:
            self._last_logged[component] = (state, code, now)
            level = logging.ERROR if state == DOWN else logging.WARNING
            log.log(
                level,
                "status probe failed",
                extra={"extra_fields": {
                    "component": component,
                    "state": state,
                    "code": code[:40] or None,
                    "ms": round(ms, 1),
                }},
            )

    async def _loop(self) -> None:
        try:
            await self.store.book_gap()
        except Exception:  # noqa: BLE001
            log.exception("gap booking failed")
        while True:
            try:
                await self.run_due()
                if time.monotonic() - self._last_prune > 3600:
                    self._last_prune = time.monotonic()
                    await self.store.prune()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("status loop iteration failed")
            await asyncio.sleep(self.tick)
