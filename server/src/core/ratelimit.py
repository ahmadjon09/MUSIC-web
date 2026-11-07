"""Token-bucket rate limiting, per session and per IP, with a global byte budget.

Buckets refill continuously; a request costs one token unless it declares a
weight (a stream seek costs less than a full download because it is cheap to serve).
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field

from .errors import RateLimited


@dataclass
class _Bucket:
    capacity: float
    refill_per_second: float
    tokens: float
    updated: float = field(default_factory=time.monotonic)

    def take(self, amount: float = 1.0) -> tuple[bool, float]:
        now = time.monotonic()
        elapsed = now - self.updated
        if elapsed > 0:
            self.tokens = min(self.capacity, self.tokens + elapsed * self.refill_per_second)
            self.updated = now
        if self.tokens >= amount:
            self.tokens -= amount
            return True, 0.0
        deficit = amount - self.tokens
        return False, deficit / self.refill_per_second if self.refill_per_second else 60.0


class TokenBucketLimiter:
    def __init__(self, per_minute: int, burst: int | None = None) -> None:
        self.capacity = float(burst if burst is not None else per_minute)
        self.refill = per_minute / 60.0
        self._buckets: dict[str, _Bucket] = {}
        self._lock = threading.Lock()

    def check(self, key: str, cost: float = 1.0) -> None:
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                bucket = _Bucket(self.capacity, self.refill, self.capacity)
                self._buckets[key] = bucket
                if len(self._buckets) > 100_000:  # memory guard under key churn
                    self._buckets.clear()
                    bucket = _Bucket(self.capacity, self.refill, self.capacity)
                    self._buckets[key] = bucket
            ok, retry_after = bucket.take(cost)
        if not ok:
            raise RateLimited(retry_after=max(1, int(retry_after) + 1))

    def prune(self) -> None:
        now = time.monotonic()
        with self._lock:
            stale = [k for k, b in self._buckets.items() if now - b.updated > 3600]
            for key in stale:
                self._buckets.pop(key, None)


class ByteBudget:
    """Sliding-window byte accounting per key (e.g. bytes an IP pulled this hour)."""

    def __init__(self, limit_bytes: int, window_seconds: int = 3600) -> None:
        self.limit = limit_bytes
        self.window = window_seconds
        self._events: dict[str, list[tuple[float, int]]] = {}
        self._lock = threading.Lock()

    def _trim(self, key: str, now: float) -> None:
        events = self._events.get(key)
        if not events:
            return
        cutoff = now - self.window
        self._events[key] = [e for e in events if e[0] >= cutoff]

    def consumed(self, key: str) -> int:
        now = time.monotonic()
        with self._lock:
            self._trim(key, now)
            return sum(amount for _, amount in self._events.get(key, []))

    def charge(self, key: str, amount: int) -> None:
        now = time.monotonic()
        with self._lock:
            self._trim(key, now)
            self._events.setdefault(key, []).append((now, amount))

    def would_exceed(self, key: str, amount: int) -> bool:
        return self.consumed(key) + amount > self.limit


class ConcurrencyGuard:
    """Counts in-flight work per key; used to cap simultaneous streams per session."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self._active: dict[str, int] = {}
        self._lock = threading.Lock()

    def acquire(self, key: str) -> bool:
        with self._lock:
            current = self._active.get(key, 0)
            if current >= self.limit:
                return False
            self._active[key] = current + 1
            return True

    def release(self, key: str) -> None:
        with self._lock:
            current = self._active.get(key, 0)
            if current <= 1:
                self._active.pop(key, None)
            else:
                self._active[key] = current - 1
