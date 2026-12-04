"""Holds a PostgreSQL open so the Rust client can be pointed at it."""

from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "server"))

import pgserver  # noqa: E402

data_dir = "/tmp/auralis-debug-postgres"
server = pgserver.get_server(data_dir)
try:
    server.psql("CREATE DATABASE auralis_debug;")
except Exception:
    pass
dsn = server.get_uri("auralis_debug")
print("DSN=" + dsn, flush=True)

from src.core.pg import Database  # noqa: E402

Database(dsn, min_size=1, max_size=2).close()
print("MIGRATED", flush=True)
for _ in range(1200):
    time.sleep(1)
