"""PostgreSQL storage: one pool, numbered migrations, one dialect.

Accounts, listening history, likes, search patterns, account documents, the
track directory and the 90-day status record all live here.

Why a database and not a file: the container's disk is wiped whenever the host
rebuilds it, and the accounts, history and uptime record behind the next request
must not be. PostgreSQL is the durable store, and it is the *only* one — there is
no local copy to keep in step with it, and no outbox to drain.

Concurrency model: a small pool of connections. A read takes one and runs on it;
a write takes one and runs inside a transaction. The event loop never waits on
the network: every call goes through ``asyncio.to_thread``.

The cursor is the same shape the SQLite one had, so the services above did not
have to change: ``execute`` returns the cursor, rows are addressable by column
name and by position, and ``rowcount`` still says how many rows a write touched.

Migrations are plain SQL files in ``server/migrations``, applied in name order and
recorded in ``schema_migrations``. Never edit a released file: add a new one.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence, TypeVar

import psycopg
from psycopg_pool import ConnectionPool

log = logging.getLogger("auralis.db")

T = TypeVar("T")

#: The SQL files, in the order they are applied.
MIGRATIONS_DIR = Path(__file__).resolve().parent.parent.parent / "migrations"

#: How many connections the pool keeps open. The host this runs on has one core,
#: so a small pool is plenty; the database, not the process, does the waiting.
POOL_MIN = 1
POOL_MAX = 8


class Row(dict):
    """One result row: by column name, and by position for the single-column counts."""

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)


class Cursor:
    """The part of a database cursor the application uses.

    ``execute`` and ``executemany`` take the same arguments as the SQLite cursor
    this replaces, and the rows come back as :class:`Row`.
    """

    def __init__(self, cursor: psycopg.Cursor) -> None:
        self._cursor = cursor

    def execute(self, sql: str, params: Sequence[Any] | None = None) -> "Cursor":
        # An empty tuple would make the driver look for placeholders in a query
        # that has none; None means "no parameters", which is what it means here.
        self._cursor.execute(sql, tuple(params) if params else None)
        return self

    def executemany(self, sql: str, params: Iterable[Sequence[Any]]) -> "Cursor":
        self._cursor.executemany(sql, [tuple(row) for row in params])
        return self

    def fetchone(self) -> Row | None:
        row = self._cursor.fetchone()
        if row is None:
            return None
        return Row(zip(self._columns(), row))

    def fetchall(self) -> list[Row]:
        columns = self._columns()
        return [Row(zip(columns, row)) for row in self._cursor.fetchall()]

    def __iter__(self):
        """Iterate the rows, the way the SQLite cursor did."""
        columns = self._columns()
        for row in self._cursor:
            yield Row(zip(columns, row))

    @property
    def rowcount(self) -> int:
        return self._cursor.rowcount

    def _columns(self) -> list[str]:
        description = self._cursor.description
        return [column.name for column in description] if description else []


def rows(cursor: Cursor) -> list[dict[str, Any]]:
    """The rows of a cursor, as plain dictionaries."""
    return [dict(row) for row in cursor.fetchall()]


class Database:
    """A pool of connections to one PostgreSQL database, with its migrations applied."""

    def __init__(
        self,
        dsn: str,
        *,
        min_size: int = POOL_MIN,
        max_size: int = POOL_MAX,
        migrate: bool = True,
    ) -> None:
        self.dsn = dsn
        self._pool = ConnectionPool(
            conninfo=dsn,
            min_size=min_size,
            max_size=max_size,
            # Autocommit, so a read opens no transaction and holds no snapshot.
            # Writes ask for one explicitly (see write_sync).
            kwargs={"autocommit": True},
            open=False,
        )
        self._pool.open()
        if migrate:
            self._migrate()

    # ------------------------------------------------------------------ setup
    def _migrate(self) -> None:
        """Apply every migration file that has not been applied yet."""
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "CREATE TABLE IF NOT EXISTS schema_migrations ("
                    "version TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)"
                )
                cur.execute("SELECT version FROM schema_migrations")
                applied = {row[0] for row in cur.fetchall()}
        for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
            version = path.name
            if version in applied:
                continue
            script = path.read_text(encoding="utf-8")
            with self._pool.connection() as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(script)
                        cur.execute(
                            "INSERT INTO schema_migrations(version, applied_at) VALUES (%s, %s)",
                            (version, int(time.time())),
                        )
            log.info("database migrated", extra={"extra_fields": {"version": version}})

    # ------------------------------------------------------------------ sync API
    def write_sync(self, fn: Callable[[Cursor], T]) -> T:
        """Run ``fn(cursor)`` inside one transaction. The transaction commits on success."""
        with self._pool.connection() as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    return fn(Cursor(cur))

    def read_sync(self, fn: Callable[[Cursor], T]) -> T:
        """Run ``fn(cursor)`` against a connection that is not in a transaction."""
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                return fn(Cursor(cur))

    # ------------------------------------------------------------------ async API
    async def write(self, fn: Callable[[Cursor], T]) -> T:
        return await asyncio.to_thread(self.write_sync, fn)

    async def read(self, fn: Callable[[Cursor], T]) -> T:
        return await asyncio.to_thread(self.read_sync, fn)

    async def ping(self) -> float:
        """Round-trip a write and a read; returns milliseconds."""
        started = time.perf_counter()
        await self.write(lambda c: c.execute("SELECT 1"))
        await self.read(lambda c: c.execute("SELECT 1").fetchone())
        return (time.perf_counter() - started) * 1000

    def close(self) -> None:
        self._pool.close()

    async def storage_report(self) -> dict[str, Any]:
        """What the database holds, and whether it is answering.

        Operator-facing: row counts say how much listener data exists, so this is
        never public. No addresses, no names, no hashes.
        """
        started = time.perf_counter()
        try:
            rows = await self.read(
                lambda c: c.execute(
                    "SELECT (SELECT COUNT(*) FROM users) AS users, "
                    "(SELECT COUNT(*) FROM auth_tokens) AS tokens, "
                    "(SELECT COUNT(*) FROM plays) AS plays, "
                    "(SELECT COUNT(*) FROM likes) AS likes, "
                    "(SELECT COUNT(*) FROM account_document) AS documents, "
                    "(SELECT COUNT(*) FROM status_probe) AS samples, "
                    "(SELECT COUNT(*) FROM schema_migrations) AS migrations"
                ).fetchone()
            )
        except Exception as exc:  # noqa: BLE001 - the report is the answer to "is it up?"
            return {"connected": False, "error": type(exc).__name__}
        report = {key: value for key, value in dict(rows or {}).items()}
        report["connected"] = True
        report["latency_ms"] = round((time.perf_counter() - started) * 1000, 1)
        report["applied_migrations"] = sorted(
            path.name for path in MIGRATIONS_DIR.glob("*.sql")
        )
        return report

    # ------------------------------------------------------------------ helpers
    def truncate_all(self) -> None:
        """Empty every table. Used by the tests between cases."""
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() "
                    "AND tablename <> 'schema_migrations'"
                )
                tables = [row[0] for row in cur.fetchall()]
            if tables:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(f"TRUNCATE {', '.join(tables)} RESTART IDENTITY CASCADE")


def default_dsn() -> str:
    """The database this process should use, from the environment."""
    dsn = os.environ.get("DATABASE_URL", "").strip()
    if not dsn:
        raise RuntimeError(
            "DATABASE_URL is not set. The accounts, history and uptime record live in "
            "PostgreSQL; point DATABASE_URL at that database."
        )
    return dsn


_CREATE_TABLE = re.compile(
    r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z_0-9]*)\s*\((.*?)\n\);",
    re.I | re.S,
)
_TABLE_CONSTRAINT = re.compile(
    r"^(primary\s+key|foreign\s+key|unique|check|constraint|exclude)\b", re.I
)


def schema_columns() -> dict[str, set[str]]:
    """The columns the migrations create, read from the migration files.

    The migrations are the only description of the schema there is, so this
    reads them rather than a live database: the answer is the same before the
    first migration runs, and it needs no connection.
    """
    columns: dict[str, set[str]] = {}
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        script = path.read_text(encoding="utf-8")
        for match in _CREATE_TABLE.finditer(script):
            table = match.group(1).lower()
            names = columns.setdefault(table, set())
            for line in match.group(2).splitlines():
                line = line.strip().rstrip(",")
                if not line or _TABLE_CONSTRAINT.match(line):
                    continue
                name = line.split()[0].strip('"').lower()
                if name:
                    names.add(name)
    return columns
