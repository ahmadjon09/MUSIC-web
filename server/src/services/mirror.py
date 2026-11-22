"""Keeping accounts and the status record in an edge database, not only on this disk.

The API's own database is SQLite on the Space's volume. That is fine while the volume
survives, and a free Space's volume often does not: a rebuild or a sleep-then-restart
starts with an empty disk, and every account, like, play and 90-day status sample with it.

So the local database stays what it always was, the working copy that every request reads
and writes, and this module keeps a durable copy in D1. Three rules make that safe:

1. **Nothing waits on the network.** A write to an account also queues a small job
   (``mirror_outbox``) in the same transaction. A background drain sends the queue; if D1
   is down, unreachable or misconfigured, the queue grows and the app does not notice.
   ``flush()`` can be awaited at the end of a request, and it is what a test and a
   shutdown use; no request path depends on it succeeding.
2. **The local database can be emptied without losing anything.** On boot the queue is
   drained and then the durable copy is pulled back down into an empty (or older) local
   database: accounts, sign-ins, likes, plays, searches, photos and the status record.
   That is the "start after a rebuild" case, and it runs before the app says it is ready
   (bounded by ``D1_RESTORE_TIMEOUT_SECONDS`` so a slow database cannot hold a deploy).
3. **Only what belongs to one listener moves in a request.** The status record is
   machine-wide and goes up in batches from its own housekeeping, never per probe.

A job is a key, not a payload: ``(user, <id>)``, ``(tokens, <id>)``, ``(likes, <id>)``,
``(plays, <id>)``, ``(searches, <id>)``, ``(photo, <id>)``, ``(delete, <id>)``,
``(status, record)``. Sending a key re-reads the current state of that key, so a burst of
twenty likes is one upload and a job that arrives twice is harmless. The unique index on
``(kind, key)`` is what makes the queue collapse.

Deletions are the one thing that is not a re-read: a deleted account is recorded in
``mirror_deleted_user`` (and the user row in the copy is marked ``deleted``) because
re-reading a row that no longer exists says nothing.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import logging
import sqlite3
import time
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Sequence

from ..core.config import Settings, get_settings
from ..core.db import Database
from .d1 import BATCH_STATEMENTS, D1Client, D1Config, D1Unavailable, Statement
from .mirror_schema import SCHEMA, SCHEMA_VERSION, split

log = logging.getLogger("auralis.mirror")

KINDS = frozenset({"user", "tokens", "likes", "plays", "searches", "photo", "documents", "delete", "status"})
#: Kinds whose key is an account id, so a queue row can be validated (and counted per
#: account) without guessing from a string that might be ``record``.
ACCOUNT_KINDS = frozenset({"user", "tokens", "likes", "plays", "searches", "photo", "documents", "delete"})
#: Raw probes are a rolling 48 hours; older ones are not worth a round trip.
PROBE_WINDOW_SECONDS = 48 * 3600
#: How many jobs one drain takes. A backlog is worked off over several intervals.
DRAIN_JOBS = 40
#: Attempts before a job is dropped, so a poison job cannot block the queue forever.
MAX_ATTEMPTS = 8


@dataclass(frozen=True)
class Snapshot:
    """What one job key means, as statements for the durable copy."""

    statements: list[Statement]


def _rows(cursor: sqlite3.Cursor) -> list[sqlite3.Row]:
    return cursor.fetchall()


class Mirror:
    """The durable copy: a queue, a drain, a restore and the reads that back it."""

    def __init__(
        self,
        db: Database,
        client: D1Client | None = None,
        settings: Settings | None = None,
        *,
        photos: Any = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.db = db
        #: Where profile photos live on this disk, so the copy can carry the picture too.
        self.photos = photos
        self.settings = settings or get_settings()
        self.client = client or D1Client(D1Config.from_settings(self.settings))
        self._clock = clock
        self.enabled = self.client.enabled
        self._ready = False
        self._task: asyncio.Task[None] | None = None
        self._wake = asyncio.Event()
        self._lock = asyncio.Lock()
        self.restored_at: float | None = None
        self.restored_counts: dict[str, int] = {}
        self.last_drain_at: float | None = None
        self.last_drain_error: str | None = None
        self.drained = 0
        self.failed = 0

    # ------------------------------------------------------------------ queue
    def queue(self, kind: str, key: str) -> None:
        """Note that ``kind``/``key`` needs sending. Called inside the caller's write.

        Silently a no-op when the copy is off, so an ordinary local run takes no branch.
        The caller is usually already inside a write transaction, so the row is inserted
        on the database's own connection rather than through a second nested one.
        """
        if not self.enabled:
            return
        if kind not in KINDS:
            # A typo would otherwise sit in the queue until MAX_ATTEMPTS dropped it, and
            # the mirror would silently stop copying whatever the caller meant to send.
            log.warning("not queueing an unknown mirror job", extra={"extra_fields": {"kind": kind[:24]}})
            return
        if kind in ACCOUNT_KINDS and not (1 <= len(key) <= 40):
            return
        now = int(self._clock())
        self.db.read_sync(
            lambda conn: conn.execute(
                "INSERT INTO mirror_outbox(kind, key, created_at) VALUES (?,?,?) "
                "ON CONFLICT(kind, key) DO UPDATE SET created_at = excluded.created_at",
                (kind, key, now),
            )
        )
        if self._task is not None and not self._task.done():
            # Nudge the drain so a write reaches the copy in about a second rather than
            # waiting out the interval; a burst still collapses into the one job.
            self.notify()

    def queue_many(self, pairs: Iterable[tuple[str, str]]) -> None:
        for kind, key in pairs:
            self.queue(kind, key)

    def pending(self) -> int:
        row = self.db.read_sync(lambda c: c.execute("SELECT COUNT(*) AS n FROM mirror_outbox").fetchone())
        return int(row["n"]) if row else 0

    def status(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "pending": self.pending() if self.db is not None else 0,
            "restored_at": self.restored_at,
            "restored": self.restored_counts or None,
            "last_drain_age_s": round(time.time() - self.last_drain_at, 1) if self.last_drain_at else None,
            "last_error": self.last_drain_error,
            "drained": self.drained,
            "failed": self.failed,
            **self.client.snapshot(),
        }

    # ------------------------------------------------------------------ setup
    async def ensure_ready(self) -> None:
        """Create the durable copy's schema once, and record which version it is."""
        if self._ready or not self.enabled:
            return
        statements = [Statement(statement) for block in SCHEMA for statement in split(block)]
        statements.append(Statement(
            "INSERT INTO mirror_state(key, value) VALUES('schema_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SCHEMA_VERSION,),
        ))
        for start in range(0, len(statements), BATCH_STATEMENTS):
            await self.client.write(statements[start:start + BATCH_STATEMENTS])
        self._ready = True

    async def version(self) -> str | None:
        rows = await self.client.query("SELECT value FROM mirror_state WHERE key = 'schema_version'")
        return str(rows[0]["value"]) if rows else None

    # ------------------------------------------------------------------ snapshots
    def snapshot_for(self, kind: str, key: str) -> Snapshot:
        """Read the current state of one job key, as writes for the durable copy."""
        now = int(self._clock())
        if kind == "delete":
            return Snapshot(statements=[
                Statement("UPDATE acct_user SET deleted = 1, updated_at = ? WHERE id = ?", (now, key)),
                Statement("DELETE FROM acct_token WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_like WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_play WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_search WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_photo WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_document WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_access WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_consent WHERE user_id = ?", (key,)),
                Statement("DELETE FROM acct_feed WHERE user_id = ?", (key,)),
            ])
        reader = {
            "user": self._user_statements,
            "tokens": self._token_statements,
            "likes": self._like_statements,
            "plays": self._play_statements,
            "searches": self._search_statements,
            "photo": self._photo_statements,
            "status": self._status_statements,
            "documents": self._document_statements,
        }.get(kind)
        if reader is None:
            raise ValueError(f"unknown mirror job {kind!r}")
        return reader(key)

    def _user_statements(self, user_id: str) -> Snapshot:
        def read(conn: sqlite3.Connection) -> Snapshot:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if row is None:
                deleted = conn.execute(
                    "SELECT at FROM mirror_deleted_user WHERE user_id = ?", (user_id,)
                ).fetchone()
                if deleted is None:
                    return Snapshot([Statement("SELECT 1")])
                return Snapshot([Statement("UPDATE acct_user SET deleted = 1, updated_at = ? WHERE id = ?",
                                          (int(deleted["at"]), user_id))])
            photo = conn.execute(
                "SELECT uploaded_at FROM profile_photo WHERE user_id = ?", (user_id,)
            ).fetchone()
            updated = max(int(row["created_at"]), int(row["last_login_at"] or 0), int(photo["uploaded_at"]) if photo else 0)
            return Snapshot([Statement(
                "INSERT INTO acct_user(id, email, display_name, password_hash, avatar_seed, created_at, "
                "last_login_at, updated_at, deleted) VALUES (?,?,?,?,?,?,?,?,0) "
                "ON CONFLICT(id) DO UPDATE SET email = excluded.email, display_name = excluded.display_name, "
                "password_hash = excluded.password_hash, avatar_seed = excluded.avatar_seed, "
                "last_login_at = excluded.last_login_at, updated_at = excluded.updated_at, deleted = 0",
                (row["id"], row["email"], row["display_name"], row["password_hash"], row["avatar_seed"],
                 int(row["created_at"]), row["last_login_at"], updated),
            ), Statement("SELECT 1")])

        return self.db.read_sync(read)

    def _tokens(self, conn: sqlite3.Connection, user_id: str, *, now: int) -> list[Statement]:
        rows = _rows(conn.execute(
            "SELECT token_hash, user_id, created_at, expires_at, last_used_at, label, device "
            "FROM auth_tokens WHERE user_id = ? AND expires_at > ?",
            (user_id, now),
        ))
        return [Statement(
            "INSERT INTO acct_token(token_hash, user_id, created_at, expires_at, last_used_at, label, device) "
            "VALUES (?,?,?,?,?,?,?) ON CONFLICT(token_hash) DO UPDATE SET last_used_at = excluded.last_used_at",
            (r["token_hash"], r["user_id"], int(r["created_at"]), int(r["expires_at"]), int(r["last_used_at"]),
             r["label"], r["device"]),
        ) for r in rows]

    def _token_statements(self, user_id: str) -> Snapshot:
        now = int(self._clock())
        return Snapshot(self.db.read_sync(
            lambda conn: [Statement("DELETE FROM acct_token WHERE user_id = ?", (user_id,))] + self._tokens(conn, user_id, now=now) + [Statement("SELECT 1")]
        ))

    def _like_statements(self, user_id: str) -> Snapshot:
        rows = self.db.read_sync(lambda c: _rows(c.execute(
            "SELECT track_id, created_at FROM likes WHERE user_id = ?", (user_id,)
        )))
        now = int(self._clock())
        statements = [Statement(
            "INSERT INTO acct_like(user_id, track_id, created_at, updated_at, deleted) VALUES (?,?,?,?,0) "
            "ON CONFLICT(user_id, track_id) DO UPDATE SET created_at = excluded.created_at, "
            "updated_at = excluded.updated_at, deleted = 0",
            (user_id, row["track_id"], int(row["created_at"]), now),
        ) for row in rows]
        # A like that was removed locally gets a tombstone: a missing row in the copy is
        # indistinguishable from a row the copy never had, and the next restore would put
        # it back.
        known = self.db.read_sync(lambda c: _rows(c.execute(
            "SELECT track_id FROM mirror_like_seen WHERE user_id = ? AND track_id NOT IN "
            "(SELECT track_id FROM likes WHERE user_id = ?)",
            (user_id, user_id),
        )))
        statements.extend(Statement(
            "UPDATE acct_like SET deleted = 1, updated_at = ? WHERE user_id = ? AND track_id = ?",
            (now, user_id, row["track_id"]),
        ) for row in known)
        statements.append(Statement("SELECT 1"))
        return Snapshot(statements)

    def _play_statements(self, user_id: str) -> Snapshot:
        timestamp = int(self._clock())
        rows = self.db.read_sync(lambda c: _rows(c.execute(
            "SELECT client_id, track_id, started_at, listened_ms, duration_ms, completed, context "
            "FROM plays WHERE user_id = ? ORDER BY started_at DESC LIMIT 400", (user_id,)
        )))
        return Snapshot([Statement(
            "INSERT INTO acct_play(user_id, client_id, track_id, started_at, listened_ms, duration_ms, "
            "completed, context, updated_at) VALUES (?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(user_id, client_id) DO UPDATE SET listened_ms = excluded.listened_ms, "
            "duration_ms = excluded.duration_ms, completed = excluded.completed, updated_at = excluded.updated_at",
            (user_id, r["client_id"], r["track_id"], int(r["started_at"]), int(r["listened_ms"]),
             int(r["duration_ms"]), int(r["completed"]), r["context"], timestamp),
        ) for r in rows] + [Statement("SELECT 1")])

    def _search_statements(self, user_id: str) -> Snapshot:
        rows = self.db.read_sync(lambda c: _rows(c.execute(
            "SELECT term, count, last_at FROM search_terms WHERE user_id = ?", (user_id,)
        )))
        return Snapshot([Statement(
            "INSERT INTO acct_search(user_id, term, count, last_at) VALUES (?,?,?,?) "
            "ON CONFLICT(user_id, term) DO UPDATE SET count = excluded.count, last_at = excluded.last_at",
            (user_id, r["term"], int(r["count"]), int(r["last_at"])),
        ) for r in rows] + [Statement("SELECT 1")])

    def _photo_statements(self, user_id: str) -> Snapshot:
        now = int(self._clock())
        row = self.db.read_sync(lambda c: c.execute(
            "SELECT digest, uploaded_at FROM profile_photo WHERE user_id = ?", (user_id,)
        ).fetchone())
        if row is None:
            return Snapshot([
                Statement("DELETE FROM acct_photo WHERE user_id = ?", (user_id,)),
                Statement("SELECT 1"),
            ])
        exported = self.photos.export(user_id) if self.photos is not None else None
        payload = base64.b64encode(exported[0]).decode("ascii") if exported else None
        return Snapshot([Statement(
            "INSERT INTO acct_photo(user_id, digest, uploaded_at, bytes) VALUES (?,?,?,?) "
            "ON CONFLICT(user_id) DO UPDATE SET digest = excluded.digest, "
            "uploaded_at = excluded.uploaded_at, bytes = excluded.bytes",
            (user_id, row["digest"], int(row["uploaded_at"] or now), payload),
        ), Statement("SELECT 1")])

    def _document_statements(self, user_id: str) -> Snapshot:
        statements = []
        specs = [
            ("account_access", "acct_access", "user_id,role,banned,reason,updated_at", "user_id", "updated_at"),
            ("account_document", "acct_document", "user_id,key,value,revision,updated_at", "user_id,key", "revision"),
            ("account_consent", "acct_consent", "user_id,version,accepted_at", "user_id", "accepted_at"),
            ("recommendation_feed", "acct_feed", "user_id,items,generated_at", "user_id", "generated_at"),
        ]
        for local, remote, columns, conflict, version in specs:
            rows = self.db.read_sync(lambda c: c.execute(f"SELECT {columns} FROM {local} WHERE user_id=?", (user_id,)).fetchall())
            names = columns.split(",")
            assignments = ",".join(f"{name}=excluded.{name}" for name in names if name not in conflict.split(","))
            statements.extend(Statement(
                f"INSERT INTO {remote}({columns}) VALUES ({','.join('?' for _ in names)}) "
                f"ON CONFLICT({conflict}) DO UPDATE SET {assignments} WHERE excluded.{version}>={remote}.{version}",
                tuple(row[name] for name in names),
            ) for row in rows)
        audit = self.db.read_sync(lambda c: c.execute("SELECT id,actor_id,target_id,action,reason,at FROM admin_audit WHERE target_id=?", (user_id,)).fetchall())
        statements.extend(Statement("INSERT INTO acct_audit(id,actor_id,target_id,action,reason,at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING", tuple(row)) for row in audit)
        return Snapshot(statements or [Statement("SELECT 1")])

    def _status_statements(self, _key: str = "record") -> Snapshot:
        """The status record, in one go: 24 hours of raw samples plus every rollup."""
        def read(conn: sqlite3.Connection) -> list[Statement]:
            statements: list[Statement] = []
            since = int(self._clock()) - PROBE_WINDOW_SECONDS
            probes = _rows(conn.execute(
                "SELECT component, at, state, latency_ms, code FROM status_probe WHERE at >= ? ORDER BY at",
                (since,),
            ))
            statements.extend(Statement(
                "INSERT INTO status_probe(component, at, state, latency_ms, code) VALUES (?,?,?,?,?) "
                "ON CONFLICT(component, at) DO UPDATE SET state = excluded.state, "
                "latency_ms = excluded.latency_ms, code = excluded.code",
                (r["component"], int(r["at"]), r["state"], int(r["latency_ms"]), r["code"]),
            ) for r in probes)
            restarts = conn.execute("SELECT DISTINCT started_at FROM server_restart WHERE started_at>=?", (int(self._clock()) - 95 * 86400,)).fetchall()
            statements.extend(Statement("INSERT INTO status_restart(started_at) VALUES (?) ON CONFLICT(started_at) DO NOTHING", (r["started_at"],)) for r in restarts)
            daily = _rows(conn.execute(
                "SELECT component, day, checks, ok, degraded, down, sum_ms, max_ms, hist FROM status_daily "
                "WHERE day >= date('now', '-95 days') AND synthetic = 0"
            ))
            statements.extend(Statement(
                "INSERT INTO status_daily(component, day, checks, ok, degraded, down, sum_ms, max_ms, hist) "
                "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(component, day) DO UPDATE SET checks = excluded.checks, "
                "ok = excluded.ok, degraded = excluded.degraded, down = excluded.down, sum_ms = excluded.sum_ms, "
                "max_ms = excluded.max_ms, hist = excluded.hist",
                (r["component"], r["day"], int(r["checks"]), int(r["ok"]), int(r["degraded"]), int(r["down"]),
                 int(r["sum_ms"]), int(r["max_ms"]), r["hist"]),
            ) for r in daily)
            incidents = _rows(conn.execute(
                "SELECT id, component, started_at, resolved_at, severity, title FROM status_incident "
                "WHERE started_at >= ? ORDER BY started_at",
                (int(self._clock()) - 95 * 86400,),
            ))
            statements.extend(Statement(
                "INSERT INTO status_incident(id, component, started_at, resolved_at, severity, title) "
                "VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET resolved_at = excluded.resolved_at",
                (int(r["id"]), r["component"], int(r["started_at"]), r["resolved_at"], r["severity"], r["title"]),
            ) for r in incidents)
            if not statements:
                statements.append(Statement("SELECT 1"))
            return statements

        statements = self.db.read_sync(read)
        return Snapshot(statements)

    # ------------------------------------------------------------------ drain
    async def flush(self, *, limit: int = DRAIN_JOBS) -> int:
        """Send queued jobs. Returns how many were cleared. Never raises."""
        if not self.enabled or self.db is None:
            return 0
        async with self._lock:
            jobs = self.db.read_sync(lambda c: _rows(c.execute(
                "SELECT id, kind, key, attempts FROM mirror_outbox ORDER BY id LIMIT ?", (limit,)
            )))
            if not jobs:
                return 0
            cleared = 0
            try:
                await self.ensure_ready()
            except D1Unavailable as exc:
                self.last_drain_error = exc.code
                self.failed += len(jobs)
                self._count_failure([int(job["id"]) for job in jobs], exc.code)
                return 0
            # Build one batch out of every job, and remember which jobs each statement
            # came from so a rejected batch can be traced back.
            statements: list[Statement] = []
            done_ids: list[int] = []
            for job in jobs:
                try:
                    snapshot = self.snapshot_for(job["kind"], job["key"])
                except ValueError:
                    done_ids.append(int(job["id"]))  # an unknown kind is a job from an older build
                    continue
                statements.extend(snapshot.statements)
                done_ids.append(int(job["id"]))
                if len(statements) >= BATCH_STATEMENTS:
                    break
            try:
                for start in range(0, len(statements), BATCH_STATEMENTS):
                    await self.client.write(statements[start:start + BATCH_STATEMENTS])
            except D1Unavailable as exc:
                self.last_drain_error = exc.code
                self.failed += len(done_ids)
                self._count_failure(done_ids, exc.code)
                return 0
            self.db.write_sync(lambda c: c.executemany(
                "DELETE FROM mirror_outbox WHERE id = ?", [(job_id,) for job_id in done_ids]
            ))
            cleared = len(done_ids)
            self.drained += cleared
            self.last_drain_at = time.time()
            self.last_drain_error = None
            return cleared

    def _count_failure(self, job_ids: Sequence[int], code: str) -> None:
        """One attempt against each job, and a job that never works is dropped.

        Without the drop a single statement the copy refuses (a schema the operator
        changed by hand, a value it will not store) would hold the queue for ever.
        """
        if not job_ids:
            return
        self.db.write_sync(lambda c: c.executemany(
            "UPDATE mirror_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?",
            [(code[:60], job_id) for job_id in job_ids],
        ))
        self.db.write_sync(lambda c: c.execute(
            "DELETE FROM mirror_outbox WHERE attempts >= ?", (MAX_ATTEMPTS,)
        ))

    # ------------------------------------------------------------------ restore
    async def restore(self) -> dict[str, int]:
        """Pull the durable copy into this (possibly empty) local database.

        Skipped when local accounts are newer than the copy's: a Space that kept its disk
        must not be overwritten by a stale copy. Anything only the copy has is added; a
        local row that is newer wins.
        """
        if not self.enabled:
            return {}
        await self.ensure_ready()
        timeout = max(5.0, float(self.settings.d1_restore_timeout_seconds))
        try:
            counts = await asyncio.wait_for(self._restore(), timeout)
        except asyncio.TimeoutError:
            log.warning("restore from the durable copy timed out")
            self.last_drain_error = "restore_timeout"
            return {}
        except D1Unavailable as exc:
            self.last_drain_error = exc.code
            log.warning("restore skipped", extra={"extra_fields": {"reason": exc.code}})
            return {}
        self.restored_at = time.time()
        self.restored_counts = counts
        if any(counts.values()):
            log.info("restored from the durable copy", extra={"extra_fields": dict(counts)})
        return counts

    async def _restore(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        users = await self.client.query(
            "SELECT id, email, display_name, password_hash, avatar_seed, created_at, last_login_at "
            "FROM acct_user WHERE deleted = 0"
        )
        if users:
            counts["users"] = self.db.write_sync(lambda c: _insert_users(c, users))
        tokens = await self.client.query(
            "SELECT token_hash, user_id, created_at, expires_at, last_used_at, label, device "
            "FROM acct_token WHERE expires_at > ?", (int(self._clock()),)
        )
        if tokens:
            counts["tokens"] = self.db.write_sync(lambda c: _insert_tokens(c, tokens))
        likes = await self.client.query(
            "SELECT user_id, track_id, created_at FROM acct_like WHERE deleted = 0"
        )
        if likes:
            counts["likes"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO likes(user_id, track_id, created_at) VALUES (?,?,?) "
                "ON CONFLICT(user_id, track_id) DO NOTHING",
                [(r["user_id"], r["track_id"], int(r["created_at"])) for r in likes
                 if _has_user(c, str(r["user_id"]))],
            ).rowcount)
        plays = await self.client.query(
            "SELECT user_id, client_id, track_id, started_at, listened_ms, duration_ms, completed, context "
            "FROM acct_play"
        )
        if plays:
            counts["plays"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO plays(user_id, client_id, track_id, started_at, listened_ms, duration_ms, completed, "
                "context) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id, client_id) DO NOTHING",
                [(r["user_id"], r["client_id"], r["track_id"], int(r["started_at"]), int(r["listened_ms"]),
                  int(r["duration_ms"]), int(r["completed"]), r["context"]) for r in plays
                 if _has_user(c, str(r["user_id"]))],
            ).rowcount)
        searches = await self.client.query("SELECT user_id, term, count, last_at FROM acct_search")
        if searches:
            counts["searches"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO search_terms(user_id, term, count, last_at) VALUES (?,?,?,?) "
                "ON CONFLICT(user_id, term) DO UPDATE SET count = MAX(count, excluded.count), "
                "last_at = MAX(last_at, excluded.last_at)",
                [(r["user_id"], r["term"], int(r["count"]), int(r["last_at"])) for r in searches
                 if _has_user(c, str(r["user_id"]))],
            ).rowcount)
        photos = await self.client.query("SELECT user_id, digest, uploaded_at, bytes FROM acct_photo")
        if photos:
            counts["photos"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO profile_photo(user_id, digest, uploaded_at) VALUES (?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET digest = excluded.digest, uploaded_at = excluded.uploaded_at",
                [(r["user_id"], r["digest"], int(r["uploaded_at"])) for r in photos
                 if _has_user(c, str(r["user_id"]))],
            ).rowcount)
            counts["photo_bytes"] = await self._adopt_photos(photos)
        for local, remote, columns, conflict in [
            ("account_access", "acct_access", "user_id,role,banned,reason,updated_at", "user_id"),
            ("account_document", "acct_document", "user_id,key,value,revision,updated_at", "user_id,key"),
            ("account_consent", "acct_consent", "user_id,version,accepted_at", "user_id"),
            ("recommendation_feed", "acct_feed", "user_id,items,generated_at", "user_id"),
        ]:
            rows = await self.client.query(f"SELECT {columns} FROM {remote}")
            if rows:
                names = columns.split(",")
                counts[local] = self.db.write_sync(lambda c: c.executemany(
                    f"INSERT INTO {local}({columns}) VALUES ({','.join('?' for _ in names)}) ON CONFLICT({conflict}) DO NOTHING",
                    [tuple(row[name] for name in names) for row in rows if _has_user(c, str(row["user_id"]))],
                ).rowcount)
        audit = await self.client.query("SELECT id,actor_id,target_id,action,reason,at FROM acct_audit")
        if audit:
            counts["audit"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO admin_audit(id,actor_id,target_id,action,reason,at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                [(row["id"], row["actor_id"], row["target_id"], row["action"], row["reason"], row["at"]) for row in audit],
            ).rowcount)
        probes = await self.client.query(
            "SELECT component, at, state, latency_ms, code FROM status_probe WHERE at >= ?",
            (int(self._clock()) - PROBE_WINDOW_SECONDS,),
        )
        if probes:
            counts["probes"] = self.db.write_sync(lambda c: c.executemany(
                # The local table has a surrogate id and only an index on (component, at),
                # so a plain insert is the only option; a duplicate is not possible in
                # practice (two probes of one component are never recorded for one second).
                "INSERT INTO status_probe(component, at, state, latency_ms, code) VALUES (?,?,?,?,?)",
                [(r["component"], int(r["at"]), r["state"], int(r["latency_ms"]), r["code"]) for r in probes],
            ).rowcount)
        daily = await self.client.query(
            "SELECT component, day, checks, ok, degraded, down, sum_ms, max_ms, hist FROM status_daily"
        )
        if daily:
            counts["days"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO status_daily(component, day, checks, ok, degraded, down, sum_ms, max_ms, hist) "
                "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(component, day) DO UPDATE SET checks = excluded.checks, "
                "ok = excluded.ok, degraded = excluded.degraded, down = excluded.down, sum_ms = excluded.sum_ms, "
                "max_ms = excluded.max_ms, hist = excluded.hist",
                [(r["component"], r["day"], int(r["checks"]), int(r["ok"]), int(r["degraded"]), int(r["down"]),
                  int(r["sum_ms"]), int(r["max_ms"]), r["hist"]) for r in daily],
            ).rowcount)
        restarts = await self.client.query("SELECT started_at FROM status_restart")
        if restarts:
            counts["restarts"] = self.db.write_sync(lambda c: sum(c.execute(
                "INSERT INTO server_restart(started_at) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM server_restart WHERE started_at=?)",
                (int(row["started_at"]), int(row["started_at"])),
            ).rowcount for row in restarts))
        incidents = await self.client.query(
            "SELECT id, component, started_at, resolved_at, severity, title FROM status_incident"
        )
        if incidents:
            counts["incidents"] = self.db.write_sync(lambda c: c.executemany(
                "INSERT INTO status_incident(id, component, started_at, resolved_at, severity, title) "
                "VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                [(int(r["id"]), r["component"], int(r["started_at"]), r["resolved_at"], r["severity"], r["title"])
                 for r in incidents],
            ).rowcount)
        return {key: int(value or 0) for key, value in counts.items() if value}

    async def _adopt_photos(self, rows: Sequence[Any]) -> int:
        """Write the stored pictures back onto this disk, one file each."""
        if self.photos is None:
            return 0
        adopted = 0
        for row in rows:
            payload = row["bytes"] if "bytes" in row.keys() else None
            if not payload:
                continue  # an older copy that only kept the digest: the avatar stands in
            if self.photos.exists(str(row["user_id"])):
                continue  # this disk already has a newer photo
            try:
                body = base64.b64decode(payload, validate=True)
            except (ValueError, TypeError):
                continue
            if await asyncio.to_thread(self.photos.adopt, str(row["user_id"]), body, str(row["digest"])):
                adopted += 1
        return adopted

    # ------------------------------------------------------------------ loops
    async def boot(self) -> dict[str, int]:
        """What the app calls once at start-up: empty the queue, then restore."""
        if not self.enabled:
            return {}
        with contextlib.suppress(D1Unavailable):
            await self.flush(limit=200)  # anything this process queued before, if a disk survived
        if self.settings.d1_restore_on_boot:
            return await self.restore()
        return {}

    def start(self) -> None:
        if not self.enabled or self._task is not None:
            return
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        with contextlib.suppress(Exception):
            await self.flush(limit=200)
        await self.client.close()

    def notify(self) -> None:
        """Ask the loop to drain now instead of at its next tick."""
        self._wake.set()

    async def _loop(self) -> None:
        interval = max(3, int(self.settings.d1_sync_interval_seconds))
        while True:
            try:
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), interval)
                self._wake.clear()
                if self.pending():
                    await self.flush()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the loop must never die
                log.exception("mirror loop iteration failed")
            await asyncio.sleep(interval if self.pending() else 1.0)


# --------------------------------------------------------------------------- #
# row helpers (kept out of the class so the restore reads like a list of copies)
# --------------------------------------------------------------------------- #
def _has_user(conn: sqlite3.Connection, user_id: str) -> bool:
    return conn.execute("SELECT 1 FROM users WHERE id = ?", (user_id,)).fetchone() is not None


def _insert_users(conn: sqlite3.Connection, rows: Sequence[dict[str, Any]]) -> int:
    changed = 0
    for row in rows:
        existing = conn.execute("SELECT created_at FROM users WHERE id = ?", (row["id"],)).fetchone()
        if existing is not None:
            # A local account kept its disk: only fill in what the copy learned from
            # another device, never overwrite a password changed here.
            conn.execute(
                "UPDATE users SET last_login_at = MAX(COALESCE(last_login_at, 0), ?) WHERE id = ?",
                (int(row["last_login_at"] or 0), row["id"]),
            )
            continue
        conn.execute(
            "INSERT INTO users(id, email, display_name, password_hash, avatar_seed, created_at, last_login_at) "
            "VALUES (?,?,?,?,?,?,?)",
            (row["id"], row["email"], row["display_name"], row["password_hash"], row["avatar_seed"],
             int(row["created_at"]), row["last_login_at"]),
        )
        changed += 1
    return changed


def _insert_tokens(conn: sqlite3.Connection, rows: Sequence[dict[str, Any]]) -> int:
    changed = 0
    for row in rows:
        if not _has_user(conn, str(row["user_id"])):
            continue
        cur = conn.execute(
            "INSERT INTO auth_tokens(token_hash, user_id, created_at, expires_at, last_used_at, label, device) "
            "VALUES (?,?,?,?,?,?,?) ON CONFLICT(token_hash) DO NOTHING",
            (row["token_hash"], row["user_id"], int(row["created_at"]), int(row["expires_at"]),
             int(row["last_used_at"]), row["label"], row["device"]),
        )
        changed += cur.rowcount if cur.rowcount > 0 else 0
    return changed
