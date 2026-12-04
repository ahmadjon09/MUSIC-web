"""Database storage: PostgreSQL (primary durable store) with SQLite fallback for local/tests.

When ``DATABASE_URL`` (``postgresql://...`` / ``postgres://...``) is configured,
accounts, listening history, likes, searches, profile photos, social/DM state and
the 90-day status history are stored directly in PostgreSQL through a pooled
``psycopg`` connection pool. When unset (local dev or ``:memory:`` tests), SQLite
in WAL mode is used behind the same interface.

Concurrency model: worker threads via ``asyncio.to_thread`` so the event loop
never blocks on network or disk I/O.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import queue
import re
import sqlite3
import threading
import time
from typing import Any, Callable, Iterable, Sequence, TypeVar

log = logging.getLogger("auralis.db")

try:
    import psycopg
    from psycopg_pool import ConnectionPool

    PG_AVAILABLE = True
    INTEGRITY_ERRORS: tuple[type[BaseException], ...] = (sqlite3.IntegrityError, psycopg.IntegrityError)
except Exception:  # pragma: no cover - optional when running without psycopg
    psycopg = None  # type: ignore[assignment]
    ConnectionPool = None  # type: ignore[assignment,misc]
    PG_AVAILABLE = False
    INTEGRITY_ERRORS = (sqlite3.IntegrityError,)

T = TypeVar("T")
READ_POOL_SIZE = 4


# --------------------------------------------------------------------------- #
# SQLite migrations (local fallback / tests)
# --------------------------------------------------------------------------- #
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
    # ---- v3: legacy placeholder migration slot (D1 outbox tables removed in v7)
    """
    SELECT 1;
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
    # ---- v7: drop legacy D1 outbox tables; add imgbb external image columns
    """
    DROP TABLE IF EXISTS mirror_outbox;
    DROP TABLE IF EXISTS mirror_state;
    DROP TABLE IF EXISTS mirror_deleted_user;
    DROP TABLE IF EXISTS mirror_like_seen;
    ALTER TABLE profile_photo ADD COLUMN imgbb_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE profile_photo ADD COLUMN delete_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE dm_message ADD COLUMN media_url TEXT NOT NULL DEFAULT '';
    """,
)


# --------------------------------------------------------------------------- #
# PostgreSQL schema migrations
# --------------------------------------------------------------------------- #
PG_MIGRATIONS: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS users (
        id            TEXT PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE,
        display_name  TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        avatar_seed   TEXT NOT NULL,
        created_at    BIGINT NOT NULL,
        last_login_at BIGINT
    );

    CREATE TABLE IF NOT EXISTS auth_tokens (
        token_hash   TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   BIGINT NOT NULL,
        expires_at   BIGINT NOT NULL,
        last_used_at BIGINT NOT NULL,
        label        TEXT NOT NULL DEFAULT '',
        device       TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_auth_tokens_device ON auth_tokens(user_id, device);

    CREATE TABLE IF NOT EXISTS tracks (
        id          TEXT PRIMARY KEY,
        source      TEXT NOT NULL,
        title       TEXT NOT NULL,
        artist      TEXT NOT NULL,
        artist_id   TEXT NOT NULL DEFAULT '',
        duration_ms BIGINT NOT NULL DEFAULT 0,
        genre       TEXT,
        art_url     TEXT,
        ref         TEXT NOT NULL DEFAULT '{}',
        first_seen  BIGINT NOT NULL,
        last_seen   BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS artists (
        id        TEXT PRIMARY KEY,
        source    TEXT NOT NULL,
        name      TEXT NOT NULL,
        permalink TEXT NOT NULL DEFAULT '',
        art_url   TEXT,
        ref       TEXT NOT NULL DEFAULT '{}',
        last_seen BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plays (
        id          BIGSERIAL PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id   TEXT NOT NULL,
        track_id    TEXT NOT NULL,
        started_at  BIGINT NOT NULL,
        listened_ms BIGINT NOT NULL DEFAULT 0,
        duration_ms BIGINT NOT NULL DEFAULT 0,
        completed   INTEGER NOT NULL DEFAULT 0,
        context     TEXT NOT NULL DEFAULT '',
        UNIQUE (user_id, client_id)
    );
    CREATE INDEX IF NOT EXISTS idx_plays_user_time ON plays(user_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_plays_user_track ON plays(user_id, track_id);

    CREATE TABLE IF NOT EXISTS likes (
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id   TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, track_id)
    );

    CREATE TABLE IF NOT EXISTS search_terms (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        term    TEXT NOT NULL,
        count   INTEGER NOT NULL DEFAULT 1,
        last_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, term)
    );

    CREATE TABLE IF NOT EXISTS status_probe (
        id         BIGSERIAL PRIMARY KEY,
        component  TEXT NOT NULL,
        at         BIGINT NOT NULL,
        state      TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        code       TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_status_probe_time ON status_probe(component, at);

    CREATE TABLE IF NOT EXISTS status_daily (
        component TEXT NOT NULL,
        day       TEXT NOT NULL,
        checks    INTEGER NOT NULL DEFAULT 0,
        ok        INTEGER NOT NULL DEFAULT 0,
        degraded  INTEGER NOT NULL DEFAULT 0,
        down      INTEGER NOT NULL DEFAULT 0,
        sum_ms    BIGINT NOT NULL DEFAULT 0,
        max_ms    INTEGER NOT NULL DEFAULT 0,
        hist      TEXT NOT NULL DEFAULT '[]',
        synthetic INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (component, day)
    );

    CREATE TABLE IF NOT EXISTS status_incident (
        id          BIGSERIAL PRIMARY KEY,
        component   TEXT NOT NULL,
        started_at  BIGINT NOT NULL,
        resolved_at BIGINT,
        severity    TEXT NOT NULL,
        title       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_status_incident_time ON status_incident(started_at);

    CREATE TABLE IF NOT EXISTS status_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS server_restart (
        id         BIGSERIAL PRIMARY KEY,
        started_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profile_photo (
        user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        digest      TEXT NOT NULL,
        uploaded_at BIGINT NOT NULL,
        imgbb_url   TEXT NOT NULL DEFAULT '',
        delete_url  TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS account_document (
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key        TEXT NOT NULL,
        value      TEXT NOT NULL,
        revision   INTEGER NOT NULL DEFAULT 1,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, key)
    );

    CREATE TABLE IF NOT EXISTS account_consent (
        user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        version     TEXT NOT NULL,
        accepted_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recommendation_feed (
        user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        items        TEXT NOT NULL,
        generated_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS account_access (
        user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        role       TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
        banned     INTEGER NOT NULL DEFAULT 0,
        reason     TEXT NOT NULL DEFAULT '',
        updated_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit (
        id        BIGSERIAL PRIMARY KEY,
        actor_id  TEXT NOT NULL,
        target_id TEXT NOT NULL,
        action    TEXT NOT NULL,
        reason    TEXT NOT NULL DEFAULT '',
        at        BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sample (
        at                  BIGINT PRIMARY KEY,
        cpu_percent         DOUBLE PRECISION,
        rss_mb              DOUBLE PRECISION,
        disk_used_percent   DOUBLE PRECISION,
        requests_per_second DOUBLE PRECISION,
        errors_per_second   DOUBLE PRECISION,
        latency_ms          DOUBLE PRECISION
    );

    CREATE TABLE IF NOT EXISTS user_follow (
        follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK(target_type IN ('user','artist')),
        target_id   TEXT NOT NULL,
        created_at  BIGINT NOT NULL,
        PRIMARY KEY (follower_id, target_type, target_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_follow_target ON user_follow(target_type, target_id);
    CREATE INDEX IF NOT EXISTS idx_user_follow_follower ON user_follow(follower_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS dm_conversation (
        id         TEXT PRIMARY KEY,
        kind       TEXT NOT NULL DEFAULT 'direct' CHECK(kind IN ('direct')),
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dm_participant (
        conversation_id TEXT NOT NULL REFERENCES dm_conversation(id) ON DELETE CASCADE,
        user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        joined_at       BIGINT NOT NULL,
        last_read_at    BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_dm_participant_user ON dm_participant(user_id, last_read_at DESC);

    CREATE TABLE IF NOT EXISTS dm_message (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES dm_conversation(id) ON DELETE CASCADE,
        sender_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind            TEXT NOT NULL DEFAULT 'text' CHECK(kind IN ('text','track','image','audio','system')),
        body            TEXT NOT NULL DEFAULT '',
        track_id        TEXT,
        media_path      TEXT,
        media_url       TEXT NOT NULL DEFAULT '',
        media_mime      TEXT,
        media_size      INTEGER,
        expires_at      BIGINT,
        created_at      BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dm_message_conv ON dm_message(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dm_message_expires ON dm_message(expires_at) WHERE expires_at IS NOT NULL;
    """,
)


# --------------------------------------------------------------------------- #
# PostgreSQL compatibility layer (sqlite3.Row / ? placeholders / ON CONFLICT)
# --------------------------------------------------------------------------- #
class CompatRow:
    """sqlite3.Row-compatible row supporting both integer and column-name indexing."""

    __slots__ = ("_cols", "_vals", "_idx")

    def __init__(self, cols: tuple[str, ...], vals: tuple[Any, ...]) -> None:
        self._cols = cols
        self._vals = vals
        self._idx = {name: i for i, name in enumerate(cols)}

    def keys(self) -> tuple[str, ...]:
        return self._cols

    def __getitem__(self, key: int | str | slice) -> Any:
        if isinstance(key, str):
            return self._vals[self._idx[key]]
        return self._vals[key]

    def __iter__(self):
        return iter(self._vals)

    def __len__(self) -> int:
        return len(self._vals)

    def __contains__(self, key: object) -> bool:
        return isinstance(key, str) and key in self._idx

    def __repr__(self) -> str:
        return f"CompatRow({dict(zip(self._cols, self._vals))!r})"


_INSERT_OR_IGNORE = re.compile(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", re.IGNORECASE)
_INSERT_STATUS_INCIDENT = re.compile(r"^\s*INSERT\s+INTO\s+status_incident\b", re.IGNORECASE)
_RETURNING = re.compile(r"\bRETURNING\b", re.IGNORECASE)


def translate_sql_for_pg(sql: str, *, escape_percent: bool = True) -> str:
    """Convert ``?`` placeholders outside quotes and SQLite-specific idioms for PostgreSQL."""
    out: list[str] = []
    in_single = False
    in_double = False
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch == "'" and not in_double:
            out.append(ch)
            if in_single and i + 1 < n and sql[i + 1] == "'":
                out.append("'")
                i += 2
                continue
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
            out.append(ch)
        elif ch == "%" and escape_percent:
            out.append("%%")
        elif ch == "?" and not in_single and not in_double:
            out.append("%s")
        else:
            out.append(ch)
        i += 1
    converted = "".join(out)
    if _INSERT_OR_IGNORE.match(converted):
        converted = _INSERT_OR_IGNORE.sub("INSERT INTO", converted, count=1)
        if "on conflict" not in converted.lower():
            converted = converted.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
    if _INSERT_STATUS_INCIDENT.match(converted) and not _RETURNING.search(converted):
        converted = converted.rstrip().rstrip(";") + " RETURNING id"
    return converted


class PgCursor:
    """Cursor wrapper returning ``CompatRow`` objects and exposing ``lastrowid``."""

    def __init__(self, raw: Any, *, want_id: bool = False) -> None:
        self._raw = raw
        self.lastrowid: int | None = None
        self.rowcount: int = getattr(raw, "rowcount", 0) or 0
        self._cols: tuple[str, ...] = tuple(desc[0] for desc in (raw.description or ()))
        if want_id and raw.description:
            row = raw.fetchone()
            if row is not None:
                self.lastrowid = int(row[0])
            self._cols = ()

    def _wrap(self, row: tuple[Any, ...] | None) -> CompatRow | None:
        if row is None:
            return None
        return CompatRow(self._cols, tuple(row))

    def fetchone(self) -> CompatRow | None:
        if not self._cols:
            return None
        return self._wrap(self._raw.fetchone())

    def fetchall(self) -> list[CompatRow]:
        if not self._cols:
            return []
        return [CompatRow(self._cols, tuple(r)) for r in self._raw.fetchall()]

    def __iter__(self):
        return iter(self.fetchall())


class PgConnection:
    """sqlite3.Connection-compatible synchronous facade over a ``psycopg`` connection."""

    def __init__(self, conn: Any) -> None:
        self._conn = conn

    def execute(self, sql: str, params: Sequence[Any] = ()) -> PgCursor:
        pg_sql = translate_sql_for_pg(sql, escape_percent=bool(params))
        want_id = _INSERT_STATUS_INCIDENT.match(sql) is not None and _RETURNING.search(pg_sql) is not None
        cur = self._conn.execute(pg_sql, tuple(params) if params else None)
        return PgCursor(cur, want_id=want_id)

    def executemany(self, sql: str, seq_of_params: Iterable[Sequence[Any]]) -> PgCursor:
        pg_sql = translate_sql_for_pg(sql, escape_percent=True)
        with self._conn.cursor() as cur:
            cur.executemany(pg_sql, [tuple(p) for p in seq_of_params])
            return PgCursor(cur)


def is_postgres_url(value: str) -> bool:
    return value.strip().lower().startswith(("postgresql://", "postgres://"))


# --------------------------------------------------------------------------- #
# Database facade
# --------------------------------------------------------------------------- #
class Database:
    """Thread-safe database handle supporting PostgreSQL (pooled) and SQLite (WAL)."""

    def __init__(
        self,
        target: str,
        *,
        pool_min: int = 2,
        pool_max: int = 12,
        pg_pool: Any = None,
    ) -> None:
        self.path = target
        self._is_pg = pg_pool is not None or is_postgres_url(target)
        self._pg_pool: Any = pg_pool
        self._lock = threading.RLock()
        self._conn: sqlite3.Connection | None = None
        self._read_pool: queue.Queue[sqlite3.Connection] = queue.Queue()
        self._read_pool_size = 0

        if self._is_pg:
            if self._pg_pool is None:
                if not PG_AVAILABLE:  # pragma: no cover
                    raise RuntimeError("psycopg is required for PostgreSQL connections")
                self._pg_pool = ConnectionPool(
                    target,
                    min_size=max(1, pool_min),
                    max_size=max(2, pool_max),
                    open=True,
                    kwargs={"autocommit": True, "prepare_threshold": None},
                )
            self._migrate_pg()
        else:
            self._conn = self._open(target, read_only=False)
            self._migrate_sqlite()
            self._init_read_pool()

    @classmethod
    def from_settings(cls, settings: Any) -> "Database":
        url = (getattr(settings, "database_url", "") or "").strip()
        if url:
            if not is_postgres_url(url):
                raise RuntimeError(
                    "DB_URL / DATABASE_URL must be a PostgreSQL URL (postgresql://... or postgres://...). "
                    "Local SQLite is disabled."
                )
            return cls(
                url,
                pool_min=int(getattr(settings, "database_pool_min", 1)),
                pool_max=int(getattr(settings, "database_pool_max", 10)),
            )
        if getattr(settings, "environment", "production") != "test":
            raise RuntimeError(
                "PostgreSQL DB_URL / DATABASE_URL is required (local SQLite is disabled). "
                "Set DB_URL in your secrets to your Neon PostgreSQL connection string."
            )
        return cls(settings.database_path)

    @property
    def backend(self) -> str:
        return "postgres" if self._is_pg else "sqlite"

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
        conn = sqlite3.connect(uri, **open_kwargs)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 8000")
        if path != ":memory:":
            if not read_only:
                conn.execute("PRAGMA journal_mode = WAL")
                conn.execute("PRAGMA synchronous = NORMAL")
                try:
                    os.chmod(path, 0o600)
                except OSError:
                    pass
            else:
                with contextlib.suppress(sqlite3.Error):
                    conn.execute("PRAGMA query_only = ON")
        return conn

    def _init_read_pool(self) -> None:
        if self.path == ":memory:":
            self._read_pool_size = 0
            return
        for _ in range(READ_POOL_SIZE):
            try:
                self._read_pool.put(self._open(self.path, read_only=True))
                self._read_pool_size += 1
            except sqlite3.Error:
                log.warning("could not open a read connection; falling back to write conn")

    def _migrate_sqlite(self) -> None:
        assert self._conn is not None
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
                log.info("database migrated", extra={"extra_fields": {"backend": "sqlite", "version": version}})

    def _migrate_pg(self) -> None:
        with self._pg_pool.connection() as raw:
            raw.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL)"
            )
            applied = {int(r[0]) for r in raw.execute("SELECT version FROM schema_migrations").fetchall()}
            for version, script in enumerate(PG_MIGRATIONS, start=1):
                if version in applied:
                    continue
                raw.execute("BEGIN")
                try:
                    for statement in _statements(script):
                        raw.execute(statement)
                    raw.execute(
                        "INSERT INTO schema_migrations(version, applied_at) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                        (version, int(time.time())),
                    )
                    raw.execute("COMMIT")
                except BaseException:
                    raw.execute("ROLLBACK")
                    raise
                log.info("database migrated", extra={"extra_fields": {"backend": "postgres", "version": version}})

    # ------------------------------------------------------------------ sync API
    def write_sync(self, fn: Callable[[Any], T]) -> T:
        if self._is_pg:
            with self._pg_pool.connection() as raw:
                raw.execute("BEGIN")
                try:
                    result = fn(PgConnection(raw))
                except BaseException:
                    raw.execute("ROLLBACK")
                    raise
                raw.execute("COMMIT")
                return result
        assert self._conn is not None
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

    def read_sync(self, fn: Callable[[Any], T]) -> T:
        if self._is_pg:
            with self._pg_pool.connection() as raw:
                return fn(PgConnection(raw))
        if self._read_pool_size <= 0:
            assert self._conn is not None
            with self._lock:
                return fn(self._conn)
        try:
            conn = self._read_pool.get(timeout=5.0)
        except queue.Empty:
            assert self._conn is not None
            with self._lock:
                return fn(self._conn)
        try:
            return fn(conn)
        finally:
            self._read_pool.put(conn)

    # ------------------------------------------------------------------ async API
    async def write(self, fn: Callable[[Any], T]) -> T:
        return await asyncio.to_thread(self.write_sync, fn)

    async def read(self, fn: Callable[[Any], T]) -> T:
        return await asyncio.to_thread(self.read_sync, fn)

    async def ping(self) -> float:
        """Round-trip a write and a read; returns milliseconds."""
        started = time.perf_counter()

        def _touch(conn: Any) -> None:
            conn.execute(
                "INSERT INTO status_meta(key, value) VALUES('db_ping', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(int(time.time())),),
            )

        await self.write(_touch)
        await self.read(lambda c: c.execute("SELECT value FROM status_meta WHERE key = 'db_ping'").fetchone())
        return (time.perf_counter() - started) * 1000

    def status(self) -> dict[str, Any]:
        """Operational summary for /internal/durable."""
        return {
            "enabled": self._is_pg,
            "backend": self.backend,
            "persistent": self._is_pg or self.path != ":memory:",
        }

    def close(self) -> None:
        if self._is_pg and self._pg_pool is not None:
            with contextlib.suppress(Exception):
                self._pg_pool.close()
            return
        if self._conn is not None:
            with self._lock:
                with contextlib.suppress(sqlite3.Error):
                    self._conn.close()
        while True:
            try:
                conn = self._read_pool.get_nowait()
            except queue.Empty:
                break
            with contextlib.suppress(sqlite3.Error):
                conn.close()


def _statements(script: str) -> list[str]:
    """Split a migration into statements (no triggers/strings with ';' in them)."""
    return [part.strip() for part in script.split(";") if part.strip()]


def rows(cursor: Any) -> list[dict[str, Any]]:
    return [dict(row) for row in cursor.fetchall()]
