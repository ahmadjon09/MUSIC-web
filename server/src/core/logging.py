"""Structured JSON logging and lightweight process metrics."""

from __future__ import annotations

import json
import logging
import re
import sys
import threading
import time
from functools import lru_cache
from typing import Any

from .endpoints import redaction_terms

# Stops at whitespace and quotes only. Media addresses can contain ")" (a "_(tag).mp3"
# suffix), so a pattern that ended at ")" would leave the query string behind.
# Swallowing a trailing bracket along with the address is the safe way to be wrong.
_URL = re.compile(r"(?:https?|wss?|ftp)://[^\s'\"<>]+", re.IGNORECASE)
_STATUS = re.compile(r"\b([45]\d\d)\b")


@lru_cache(maxsize=1)
def _terms_pattern() -> "re.Pattern[str] | None":
    terms = sorted(redaction_terms(), key=len, reverse=True)
    return re.compile("|".join(re.escape(t) for t in terms), re.IGNORECASE) if terms else None


def redact(text: str) -> str:
    """Remove addresses and source names from text bound for a log.

    Operators keep the shape of the event (what failed, which status code); what
    they lose is anything that would tell a reader of the container logs where the
    catalogue comes from. Idempotent, and cheap enough for every record.
    """
    if not text:
        return text
    text = _URL.sub("<url>", text)
    pattern = _terms_pattern()
    return pattern.sub("***", text) if pattern else text


def safe_reason(exc: BaseException) -> str:
    """The exception class plus an HTTP status when its text mentions one.

    Third-party exception messages quote URLs, hosts and site names; this keeps
    only what is useful for triage (``DownloadError 403``) and drops the rest.
    """
    match = _STATUS.search(str(exc))
    name = type(exc).__name__
    return f"{name} {match.group(1)}" if match else name


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": round(time.time(), 3),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": redact(record.getMessage()),
        }
        for key, value in getattr(record, "extra_fields", {}).items():
            payload[key] = redact(value) if isinstance(value, str) else value
        if record.exc_info:
            payload["exc"] = redact(self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


class HumanFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        stamp = time.strftime("%H:%M:%S", time.localtime(record.created))
        extras = getattr(record, "extra_fields", {})
        tail = redact(" ".join(f"{k}={v}" for k, v in extras.items()))
        return f"{stamp} {record.levelname:<5} {redact(record.getMessage())} {tail}".rstrip()


def configure_logging(json_output: bool = True, level: int = logging.INFO) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter() if json_output else HumanFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level)
    for noisy in ("httpx", "httpcore", "uvicorn.access", "gradio", "matplotlib"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


class Metrics:
    """Process-local counters and timers, exposed at /internal/metrics."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counters: dict[str, int] = {}
        self._timings: dict[str, list[float]] = {}
        self._gauges: dict[str, float] = {}
        self.started_at = time.time()

    def incr(self, name: str, amount: int = 1) -> None:
        with self._lock:
            self._counters[name] = self._counters.get(name, 0) + amount

    def observe(self, name: str, seconds: float) -> None:
        with self._lock:
            bucket = self._timings.setdefault(name, [])
            bucket.append(seconds)
            if len(bucket) > 5000:
                del bucket[:-2000]

    def gauge(self, name: str, value: float) -> None:
        with self._lock:
            self._gauges[name] = value

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            timings = {
                name: {
                    "count": len(values),
                    "avg_ms": round(1000 * sum(values) / len(values), 2) if values else 0,
                    "p95_ms": round(1000 * _p95(values), 2) if values else 0,
                    "max_ms": round(1000 * max(values), 2) if values else 0,
                }
                for name, values in self._timings.items()
            }
            return {
                "uptime_seconds": round(time.time() - self.started_at, 1),
                "counters": dict(self._counters),
                "gauges": dict(self._gauges),
                "timings": timings,
            }


def _p95(values: list[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, int(round(0.95 * (len(ordered) - 1)))))
    return ordered[index]


metrics = Metrics()
