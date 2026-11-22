"""Durable twelve-hour recommendation snapshots, refreshed outside request handling."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any

from ..core.db import Database
from .catalog.recommend import Recommender

TTL = 12 * 3600
log = logging.getLogger("auralis.feeds")


class FeedWorker:
    def __init__(self, db: Database, recommender: Recommender, mirror=None):
        self.mirror = mirror
        self.db = db
        self.recommender = recommender
        self.pending: dict[str, asyncio.Task] = {}
        self.slots = asyncio.Semaphore(1)

    async def get(self, user_id: str, *, refresh: bool = False) -> dict[str, Any]:
        row = await self.db.read(lambda c: c.execute(
            "SELECT items,generated_at FROM recommendation_feed WHERE user_id=?", (user_id,)
        ).fetchone())
        if row is not None and not refresh:
            if time.time() - row["generated_at"] >= TTL:
                self.schedule(user_id)
            return {"items": json.loads(row["items"]), "next_cursor": None, "generated_at": row["generated_at"]}
        return await asyncio.shield(self.schedule(user_id))

    def schedule(self, user_id: str) -> asyncio.Task:
        if user_id not in self.pending:
            task = asyncio.create_task(self.build(user_id))
            self.pending[user_id] = task
            def done(completed):
                self.pending.pop(user_id, None)
                if not completed.cancelled() and completed.exception():
                    log.warning("feed refresh failed")
            task.add_done_callback(done)
        return self.pending[user_id]

    async def build(self, user_id: str) -> dict[str, Any]:
        async with self.slots:
            return await self._build(user_id)

    async def _build(self, user_id: str) -> dict[str, Any]:
        from .account_documents import AccountDocuments
        state = await AccountDocuments(self.db).read(user_id)
        genres = [key.split(":", 1)[1] for key, entry in state.items() if key.startswith("interest:") and entry["value"]]
        items, _ = await asyncio.wait_for(self.recommender.recommend(user_id=user_id, genres=genres, limit=50), 90)
        now = int(time.time())
        # Empty upstream results must not destroy a usable old feed.
        if items:
            await self.db.write(lambda c: c.execute(
                "INSERT INTO recommendation_feed(user_id,items,generated_at) VALUES (?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET items=excluded.items,generated_at=excluded.generated_at",
                (user_id, json.dumps(items), now),
            ))
        if items and self.mirror is not None:
            self.mirror.queue("documents", user_id)
        return {"items": items, "next_cursor": None, "generated_at": now}

    async def run(self) -> None:
        while True:
            try:
                rows = await self.db.read(lambda c: c.execute(
                    "SELECT DISTINCT u.id FROM users u JOIN auth_tokens t ON t.user_id=u.id "
                    "LEFT JOIN recommendation_feed f ON f.user_id=u.id "
                    "WHERE t.expires_at>? AND t.last_used_at>? AND (f.generated_at IS NULL OR f.generated_at<=?)",
                    (int(time.time()), int(time.time()) - 30 * 86400, int(time.time()) - TTL),
                ).fetchall())
                # Bound upstream work on small hosts.
                for row in rows:
                    try:
                        await asyncio.shield(self.schedule(row["id"]))
                    except Exception:
                        log.warning("scheduled feed unavailable")
            except asyncio.CancelledError:
                raise
            except Exception:
                log.warning("feed scheduler unavailable")
            await asyncio.sleep(300)

    async def stop(self) -> None:
        tasks = list(self.pending.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
