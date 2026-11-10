"""A small, honest availability window for the status page.

The Space runs one process with in-memory state, so there is no durable history to
compute a real SLA from. Rather than invent a percentage, this module records what
the process itself observed: one sample per minute plus one per status request,
each marked ok or degraded from the last upstream outcome. The number it reports
is therefore "share of observations that were healthy while this process was
alive", and the API labels it that way.

Samples are capped, so memory is bounded no matter how long the process runs.
"""

from __future__ import annotations

import math
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

#: One day of one-minute samples. The cap is what makes this safe to keep in RAM.
MAX_SAMPLES = 1440
#: Two samples closer together than this are collapsed into one.
MIN_GAP_SECONDS = 20.0
DEFAULT_WINDOW_SECONDS = 3600


@dataclass
class HealthWindow:
    """Rolling ok/degraded observations, oldest first."""

    samples: deque[tuple[float, bool]] = field(default_factory=lambda: deque(maxlen=MAX_SAMPLES))

    def record(self, ok: bool, now: float | None = None) -> None:
        moment = time.time() if now is None else now
        if self.samples and moment - self.samples[-1][0] < MIN_GAP_SECONDS:
            # Replace the previous observation instead of stacking duplicates:
            # the page polls, and a poll is not new evidence.
            self.samples[-1] = (moment, ok)
            return
        self.samples.append((moment, ok))

    def snapshot(self, window_seconds: int = DEFAULT_WINDOW_SECONDS, now: float | None = None) -> dict[str, Any]:
        moment = time.time() if now is None else now
        cutoff = moment - window_seconds
        recent = [sample for sample in self.samples if sample[0] >= cutoff]
        total = len(recent)
        healthy = sum(1 for _at, ok in recent if ok)
        percent = round(100.0 * healthy / total, 1) if total else None
        return {
            "window_seconds": window_seconds,
            "samples": total,
            "healthy": healthy,
            # None, not 100: with no observations there is nothing to claim.
            "uptime_percent": percent,
        }

    def clear(self) -> None:
        self.samples.clear()


def probe_upstream(services: Any) -> bool:
    """Healthy means 'the last catalogue call did not fail', not 'the port is open'."""
    probe = getattr(getattr(services, "soundcloud", None), "diagnostics", None)
    if not callable(probe):
        return True
    try:
        report = probe()
    except Exception:  # noqa: BLE001 - a broken probe is reported, never raised
        return False
    if not isinstance(report, dict):
        return True
    return not report.get("last_error")


def degraded_reasons(services: Any) -> list[str]:
    """Short, non-sensitive explanations. Never paths, hosts or versions."""
    reasons: list[str] = []
    probe = getattr(getattr(services, "soundcloud", None), "diagnostics", None)
    if callable(probe):
        try:
            report = probe() or {}
        except Exception:  # noqa: BLE001
            report = {}
        if isinstance(report, dict) and report.get("last_error"):
            reasons.append("catalogue upstream is failing")
    audio = getattr(services, "audio", None)
    stats = getattr(audio, "stats", None)
    if callable(stats):
        try:
            counts = stats() or {}
        except Exception:  # noqa: BLE001
            counts = {}
        if isinstance(counts, dict):
            queued = int(counts.get("tracks_transcoding", 0) or 0)
            if queued > 50:
                reasons.append("transcode queue is long")
            free = counts.get("disk_free")
            if isinstance(free, (int, float)) and free < 200 * 1024**2:
                reasons.append("local audio cache is nearly full")
    return reasons


def format_uptime(seconds: float) -> str:
    """'3 d 4 h', '42 min', '18 s'. Cheap formatting for the UI's benefit."""
    total = max(0, int(seconds))
    days, rem = divmod(total, 86_400)
    hours, rem = divmod(rem, 3600)
    minutes, secs = divmod(rem, 60)
    if days:
        return f"{days} d {hours} h"
    if hours:
        return f"{hours} h {minutes} min"
    if minutes:
        return f"{minutes} min"
    return f"{secs} s"


def percentile(values: list[float], fraction: float) -> float | None:
    """Nearest-rank percentile. Good enough for a handful of probes."""
    if not values:
        return None
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, math.ceil(fraction * len(ordered)) - 1))
    return round(ordered[index], 1)
