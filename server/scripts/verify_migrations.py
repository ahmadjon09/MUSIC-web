"""Applies every migration to a fresh PostgreSQL and prints what it produced.

Run it against a database that may be thrown away:

    python -m scripts.verify_migrations postgresql://postgres@127.0.0.1/postgres

It fails when a migration does not apply, and prints the tables and columns the
result has, so a change to a migration is visible in the log and not only in a
failing test.
"""

from __future__ import annotations

import asyncio
import sys

from src.core.pg import Database, MIGRATIONS_DIR


async def main(dsn: str) -> int:
    files = sorted(path.name for path in MIGRATIONS_DIR.glob("*.sql"))
    print(f"{len(files)} migrations: {', '.join(files)}")

    database = Database(dsn, min_size=1, max_size=2)
    try:
        report = await database.storage_report()
        print(f"applied: {', '.join(report['applied_migrations'])}")

        tables = database.read_sync(
            lambda cursor: cursor.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
            ).fetchall()
        )
        print(f"tables: {', '.join(row['tablename'] for row in tables)}")

        for name in ("hosted_image", "profile_photo"):
            columns = database.read_sync(
                lambda cursor, name=name: cursor.execute(
                    "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                    "WHERE table_name = %s ORDER BY ordinal_position",
                    (name,),
                ).fetchall()
            )
            if not columns:
                print(f"{name}: MISSING")
                return 1
            shape = ", ".join(f"{row['column_name']} {row['data_type']}" for row in columns)
            print(f"{name}: {shape}")

        count = database.read_sync(lambda cursor: cursor.execute("SELECT count(*) AS n FROM hosted_image").fetchone())
        print(f"hosted_image rows: {count['n']}")
    finally:
        database.close()
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(2)
    raise SystemExit(asyncio.run(main(sys.argv[1])))
