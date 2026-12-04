"""Async read-through cache: single-flight, stale-while-revalidate, stale-if-error.

Three behaviours, in the order a request meets them:

1. **Fresh** (age <= ``ttl``): returned as is.
2. **Stale** (age <= ``ttl + stale``): returned at once while one background task
   refreshes the entry.
3. **Expired or missing**: callers wait on a single shared fill. If the fill
   fails and an old value exists younger than ``ttl + keep_on_error``, that value
   is returned instead of the failure. This is what keeps search working when the
   upstream is down: yesterday's listing beats an error page.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable

log = logging.getLogger("auralis.cache")


class SwrCache:
    def __init__(
        self,
        ttl: float,
        stale: float = 300,
        *,
        keep_on_error: float = 0,
        max_items: int = 2000,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.ttl = ttl
        self.stale = stale
        self.keep_on_error = keep_on_error
        self.max_items = max_items
        self._clock = clock
        self._data: OrderedDict[str, tuple[float, Any]] = OrderedDict()
        self._fills: dict[str, asyncio.Task[Any]] = {}
        self.hits: int = 0
        self.misses: int = 0
        self.stale_hits: int = 0

    # ------------------------------------------------------------------ plain access
    def get(self, key: str) -> tuple[bool, Any, bool]:
        """``(hit, value, is_stale)``; an entry past the stale window is a miss."""
        item = self._data.get(key)
        if item is None:
            self.misses += 1
            return False, None, False
        stamped, value = item
        age = self._clock() - stamped
        if age <= self.ttl:
            self._data.move_to_end(key)
            self.hits += 1
            return True, value, False
        if age <= self.ttl + self.stale:
            self._data.move_to_end(key)
            self.stale_hits += 1
            return True, value, True
        self.misses += 1
        return False, None, False

    def set(self, key: str, value: Any) -> None:
        if key in self._data:
            self._data.move_to_end(key)
        elif len(self._data) >= self.max_items:
            self._prune_expired()
            if len(self._data) >= self.max_items:
                for _ in range(max(1, self.max_items // 4)):
                    self._data.popitem(last=False)
        self._data[key] = (self._clock(), value)

    def _prune_expired(self) -> int:
        cutoff = self.ttl + max(self.stale, self.keep_on_error)
        now = self._clock()
        expired = [k for k, (stamped, _) in self._data.items() if now - stamped > cutoff]
        for k in expired:
            self._data.pop(k, None)
        return len(expired)

    def stats(self) -> dict[str, int]:
        return {
            "size": len(self._data),
            "hits": self.hits,
            "stale_hits": self.stale_hits,
            "misses": self.misses,
        }

    def _salvage(self, key: str) -> tuple[bool, Any]:
        item = self._data.get(key)
        if item is None or self.keep_on_error <= 0:
            return False, None
        if self._clock() - item[0] <= self.ttl + self.keep_on_error:
            return True, item[1]
        return False, None

    def clear(self) -> None:
        """Forget every value. In-flight fills are left to finish into an empty cache."""
        self._data.clear()

    def __len__(self) -> int:
        return len(self._data)

    # ------------------------------------------------------------------ read-through
    async def through(self, key: str, factory: Callable[[], Awaitable[Any]]) -> Any:
        hit, value, is_stale = self.get(key)
        if hit and not is_stale:
            return value
        if hit and is_stale:
            self._refresh_in_background(key, factory)
            return value

        task = self._fills.get(key)
        if task is None or task.done():
            task = asyncio.create_task(self._fill(key, factory))
            self._fills[key] = task
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            raise
        except Exception:
            salvaged, old = self._salvage(key)
            if salvaged:
                log.info("serving stale value after a failed refresh", extra={"extra_fields": {"key": key[:24]}})
                return old
            raise
        finally:
            if task.done():
                self._fills.pop(key, None)

    def _refresh_in_background(self, key: str, factory: Callable[[], Awaitable[Any]]) -> None:
        task = self._fills.get(key)
        if task is not None and not task.done():
            return
        task = asyncio.create_task(self._fill(key, factory))
        self._fills[key] = task

        def _done(finished: asyncio.Task[Any]) -> None:
            self._fills.pop(key, None)
            if not finished.cancelled() and finished.exception() is not None:
                log.info("background refresh failed", extra={"extra_fields": {"key": key[:24]}})

        task.add_done_callback(_done)

    async def _fill(self, key: str, factory: Callable[[], Awaitable[Any]]) -> Any:
        value = await factory()
        self.set(key, value)
        return value
