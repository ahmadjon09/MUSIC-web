"""SQLite storage: one file, WAL mode, versioned migrations.

Accounts, listening history, likes, search patterns, the track directory and the
90-day status record all live here. SQLite is enough for a single-process Space:
writes are tens per second at most, and one file is trivial to back up.

Concurrency model: a single connection guarded by a lock, used from worker
threads (``asyncio.to_thread``) so the event loop never blocks on disk. WAL mode
keeps readers from waiting on the writer when a second process opens the file for
a backup.

The disk must be durable for the data to be. On a Hugging Face Space that means
persistent storage mounted at ``/data`` (see ``core/config.resolve_data_dir``).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import queue
import sqlite3
import threading
from typing import Any, Callable, TypeVar

log = logging.getLogger("auralis.db")

T = TypeVar("T")
READ_POOL_SIZE = 4

#: Ordered, append-only. Never edit a released entry; add a new one.
MIGRATIONS: tuple[str, ...] = (
    # ---- v1: accounts, library, catalogue directory, status
    """
    CREATE TABLE users (
        id            TEXT PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE,
        display_name  TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        avatar_seed   TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        last_login_at INTEGER
    );

    CREATE TABLE auth_tokens (
        token_hash   TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        label        TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);

    CREATE TABLE tracks (
        id          TEXT PRIMARY KEY,
        source      TEXT NOT NULL,
        title       TEXT NOT NULL,
        artist      TEXT NOT NULL,
        artist_id   TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        genre       TEXT,
        art_url     TEXT,
        ref         TEXT NOT NULL DEFAULT '{}',
        first_seen  INTEGER NOT NULL,
        last_seen   INTEGER NOT NULL
    );

    CREATE TABLE artists (
        id        TEXT PRIMARY KEY,
        source    TEXT NOT NULL,
        name      TEXT NOT NULL,
        permalink TEXT NOT NULL DEFAULT '',
        art_url   TEXT,
        ref       TEXT NOT NULL DEFAULT '{}',
        last_seen INTEGER NOT NULL
    );

    CREATE TABLE plays (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id   TEXT NOT NULL,
        track_id    TEXT NOT NULL,
        started_at  INTEGER NOT NULL,
        listened_ms INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        completed   INTEGER NOT NULL DEFAULT 0,
        context     TEXT NOT NULL DEFAULT '',
        UNIQUE (user_id, client_id)
    );
    CREATE INDEX idx_plays_user_time ON plays(user_id, started_at DESC);
    CREATE INDEX idx_plays_user_track ON plays(user_id, track_id);

    CREATE TABLE likes (
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id   TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, track_id)
    );

    CREATE TABLE search_terms (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        term    TEXT NOT NULL,
        count   INTEGER NOT NULL DEFAULT 1,
        last_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, term)
    );

    CREATE TABLE status_probe (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        component  TEXT NOT NULL,
        at         INTEGER NOT NULL,
        state      TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        code       TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_status_probe_time ON status_probe(component, at);

    CREATE TABLE status_daily (
        component TEXT NOT NULL,
        day       TEXT NOT NULL,
        checks    INTEGER NOT NULL DEFAULT 0,
        ok        INTEGER NOT NULL DEFAULT 0,
        degraded  INTEGER NOT NULL DEFAULT 0,
        down      INTEGER NOT NULL DEFAULT 0,
        sum_ms    INTEGER NOT NULL DEFAULT 0,
        max_ms    INTEGER NOT NULL DEFAULT 0,
        hist      TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (component, day)
    );

    CREATE TABLE status_incident (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        component   TEXT NOT NULL,
        started_at  INTEGER NOT NULL,
        resolved_at INTEGER,
        severity    TEXT NOT NULL,
        title       TEXT NOT NULL
    );
    CREATE INDEX idx_status_incident_time ON status_incident(started_at);

    CREATE TABLE status_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    """,
    # ---- v2: a profile photo, and sign-ins that name the device that holds them
    """
    CREATE TABLE profile_photo (
        user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        digest     TEXT NOT NULL,
        uploaded_at INTEGER NOT NULL
    );

    ALTER TABLE auth_tokens ADD COLUMN device TEXT NOT NULL DEFAULT '';
    CREATE INDEX idx_auth_tokens_device ON auth_tokens(user_id, device);
    """,
    # ---- v3: what the durable copy still owes (see services/mirror.py)
    """
    CREATE TABLE mirror_outbox (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        kind       TEXT NOT NULL,
        key        TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        attempts   INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX idx_mirror_outbox_key ON mirror_outbox(kind, key);

    CREATE TABLE mirror_state (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE mirror_deleted_user (
        user_id TEXT PRIMARY KEY,
        at      INTEGER NOT NULL
    );

    -- Every track this account has ever liked on this device, so a like removed here can
    -- be turned into a tombstone in the durable copy (see services/mirror.py).
    CREATE TABLE mirror_like_seen (
        user_id  TEXT NOT NULL,
        track_id TEXT NOT NULL,
        PRIMARY KEY (user_id, track_id)
    );
    """,
    # ---- v4: account documents, consent receipts and pre-generated feeds
    """
    CREATE TABLE account_document (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, key)
    );
    CREATE TABLE account_consent (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        version TEXT NOT NULL,
        accepted_at INTEGER NOT NULL
    );
    CREATE TABLE recommendation_feed (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        items TEXT NOT NULL,
        generated_at INTEGER NOT NULL
    );
    CREATE TABLE server_restart (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL
    );
    ALTER TABLE status_daily ADD COLUMN synthetic INTEGER NOT NULL DEFAULT 0;
    """,
    # ---- v5: operator access, audit trail and measured operational samples
    """
    CREATE TABLE account_access (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
        banned INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        action TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        at INTEGER NOT NULL
    );
    CREATE TABLE admin_sample (
        at INTEGER PRIMARY KEY,
        cpu_percent REAL,
        rss_mb REAL,
        disk_used_percent REAL,
        requests_per_second REAL,
        errors_per_second REAL,
        latency_ms REAL
    );
    DELETE FROM status_daily WHERE synthetic=1;
    """,
    # ---- v6: social follows, direct messaging, media attachments with TTL
    """
    CREATE TABLE user_follow (
        follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK(target_type IN ('user','artist')),
        target_id   TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        PRIMARY KEY (follower_id, target_type, target_id)
    );
    CREATE INDEX idx_user_follow_target ON user_follow(target_type, target_id);
    CREATE INDEX idx_user_follow_follower ON user_follow(follower_id, created_at DESC);

    CREATE TABLE dm_conversation (
        id          TEXT PRIMARY KEY,
        kind        TEXT NOT NULL DEFAULT 'direct' CHECK(kind IN ('direct')),
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );

    CREATE TABLE dm_participant (
        conversation_id TEXT NOT NULL REFERENCES dm_conversation(id) ON DELETE CASCADE,
        user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        joined_at       INTEGER NOT NULL,
        last_read_at    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_id, user_id)
    );
    CREATE INDEX idx_dm_participant_user ON dm_participant(user_id, last_read_at DESC);

    CREATE TABLE dm_message (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES dm_conversation(id) ON DELETE CASCADE,
        sender_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind            TEXT NOT NULL DEFAULT 'text' CHECK(kind IN ('text','track','image','audio','system')),
        body            TEXT NOT NULL DEFAULT '',
        track_id        TEXT,
        media_path      TEXT,
        media_mime      TEXT,
        media_size      INTEGER,
        expires_at      INTEGER,
        created_at      INTEGER NOT NULL
    );
    CREATE INDEX idx_dm_message_conv ON dm_message(conversation_id, created_at DESC);
    CREATE INDEX idx_dm_message_expires ON dm_message(expires_at) WHERE expires_at IS NOT NULL;
    """,


)


class Database:
    """A thread-safe handle on one SQLite file (or ``:memory:`` in tests).

    File-backed databases use WAL with one write connection (serialized) and a small
    pool of read-only connections for concurrent reads. This keeps read-heavy traffic
    (auth checks, catalogue lookups, status snapshot) from queueing behind each other.
    """

    def __init__(self, path: str) -> None:
        self.path = path
        self._lock = threading.RLock()
        self._conn = self._open(path, read_only=False)
        self._read_pool: queue.Queue[sqlite3.Connection] = queue.Queue()
        self._read_pool_size = 0
        self._migrate()
        self._init_read_pool()

    # ------------------------------------------------------------------ setup
    @staticmethod
    def _open(path: str, *, read_only: bool = False) -> sqlite3.Connection:
        if path != ":memory:":
            directory = os.path.dirname(os.path.abspath(path))
            os.makedirs(directory, exist_ok=True)
        uri = path
        open_kwargs: dict[str, Any] = {"check_same_thread": False, "isolation_level": None, "timeout": 10.0}
        if read_only and path != ":memory:":
            uri = f"file:{os.path.abspath(path)}?mode=ro"
            open_kwargs["uri"] = True
        # isolation_level=None: autocommit, transactions are explicit (see ``write_sync``).
        conn = sqlite3.connect(uri, **open_kwargs)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 8000")
        if path != ":memory:":
            if not read_only:
                conn.execute("PRAGMA journal_mode = WAL")
                conn.execute("PRAGMA synchronous = NORMAL")
                try:
                    os.chmod(path, 0o600)  # the file holds password hashes
                except OSError:
                    pass
            else:
                # Read-only connections just need to see WAL state.
                with contextlib.suppress(sqlite3.Error):
                    conn.execute("PRAGMA query_only = ON")
        return conn

    def _init_read_pool(self) -> None:
        if self.path == ":memory:":
            # :memory: is private per connection; keep reads on the single write conn.
            self._read_pool_size = 0
            return
        for _ in range(READ_POOL_SIZE):
            try:
                self._read_pool.put(self._open(self.path, read_only=True))
                self._read_pool_size += 1
            except sqlite3.Error:
                log.warning("could not open a read connection; falling back to write conn")

    def _migrate(self) -> None:
        with self._lock:
            current = int(self._conn.execute("PRAGMA user_version").fetchone()[0])
            for version, script in enumerate(MIGRATIONS, start=1):
                if version <= current:
                    continue
                self._conn.execute("BEGIN IMMEDIATE")
                try:
                    for statement in _statements(script):
                        self._conn.execute(statement)
                    self._conn.execute(f"PRAGMA user_version = {version}")
                    self._conn.execute("COMMIT")
                except BaseException:
                    self._conn.execute("ROLLBACK")
                    raise
                log.info("database migrated", extra={"extra_fields": {"version": version}})

    # ------------------------------------------------------------------ sync API
    def write_sync(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        """Run ``fn(conn)`` inside one write transaction.

        Nest-safe: if the current thread is already inside a write transaction on this
        connection, the function runs inside that transaction (no nested BEGIN/COMMIT).
        """
        with self._lock:
            if self._conn.in_transaction:
                return fn(self._conn)
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                result = fn(self._conn)
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            self._conn.execute("COMMIT")
            return result

    def read_sync(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        if self._read_pool_size <= 0:
            with self._lock:
                return fn(self._conn)
        try:
            conn = self._read_pool.get(timeout=5.0)
        except queue.Empty:
            # Under extreme contention, fall back to the write connection rather than failing.
            with self._lock:
                return fn(self._conn)
        try:
            return fn(conn)
        finally:
            self._read_pool.put(conn)

    # ------------------------------------------------------------------ async API
    async def write(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        return await asyncio.to_thread(self.write_sync, fn)

    async def read(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        return await asyncio.to_thread(self.read_sync, fn)

    async def ping(self) -> float:
        """Round-trip a write and a read; returns milliseconds."""
        import time

        started = time.perf_counter()

        def _touch(conn: sqlite3.Connection) -> None:
            conn.execute(
                "INSERT INTO status_meta(key, value) VALUES('db_ping', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(int(time.time())),),
            )

        await self.write(_touch)
        await self.read(lambda c: c.execute("SELECT value FROM status_meta WHERE key = 'db_ping'").fetchone())
        return (time.perf_counter() - started) * 1000

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:  # pragma: no cover
                pass
        while True:
            try:
                conn = self._read_pool.get_nowait()
            except queue.Empty:
                break
            try:
                conn.close()
            except sqlite3.Error:  # pragma: no cover
                pass


def _statements(script: str) -> list[str]:
    """Split a migration into statements (no triggers/strings with ';' in them)."""
    return [part.strip() for part in script.split(";") if part.strip()]


def rows(cursor: sqlite3.Cursor) -> list[dict[str, Any]]:
    return [dict(row) for row in cursor.fetchall()]
