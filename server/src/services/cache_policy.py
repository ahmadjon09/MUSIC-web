"""What stays on disk, and what gets evicted.

The cache has two jobs that pull in opposite directions: keep streaming cheap
(the hot path is a rename + ``pread``) and keep the Space's 50 GB disk from
filling with tracks nobody plays. Left to mtime alone, eviction throws away the
most-played track in the library the moment it has been sitting untouched for a
few hours while a hundred one-off listens survive; the cache slowly becomes a
museum of everything instead of a working set.

So the policy scores every completed file and evicts the lowest scores first:

    score = play_count + 2 ** (recency_half_life_hours / hours_since_access)

* ``play_count`` is the number of distinct times a track started streaming. The
  long tail (heard once, weeks ago) scores 1; a favourite scores in the dozens.
* The recency term is a float half-life: a track heard 30 minutes ago gets
  ``2 ** (6 / 0.5) = 4096`` — it dominates, which is correct, because it is the
  one the listener is most likely to seek in or replay in the next minute.
  Freshness decays back to ~1 after one half-life, i.e. the counter takes over.

Eviction runs in two passes, both respecting the 10 GB ceiling:

1. **Age.** Anything untouched for ``audio_cache_ttl_seconds`` (default 24 h) and
   not being listened to now is dropped regardless of score. Ephemeral catalogue
   listening should not accumulate forever.
2. **Pressure.** While the cache is over its ceiling, drop the lowest-scoring
   files until it is back under 85 % of the ceiling, so trimming does not run on
   every single play once the disk is full.

Play counts survive the audio file: they live in ``usage.json`` next to the cache
directory, are updated atomically, and are reloaded on start. Losing the audio is
cheap (one remux); losing the ranking is not.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import time
from dataclasses import dataclass, field

log = logging.getLogger("auralis.cache")

USAGE_FILE = "usage.json"
FLUSH_INTERVAL = 30.0
MAX_TRACKED = 20_000


@dataclass
class Usage:
    """Per-track listening history used only to rank eviction survivors."""

    root: str
    plays: dict[str, int] = field(default_factory=dict)
    last_play: dict[str, float] = field(default_factory=dict)
    _dirty: bool = False
    _last_flush: float = 0.0

    @property
    def path(self) -> str:
        return os.path.join(self.root, USAGE_FILE)

    def load(self) -> None:
        try:
            with open(self.path, encoding="utf-8") as handle:
                raw = json.load(handle)
        except (OSError, ValueError):
            return
        plays = raw.get("plays")
        last = raw.get("last_play")
        if isinstance(plays, dict):
            self.plays = {str(k): int(v) for k, v in plays.items() if isinstance(v, (int, float))}
        if isinstance(last, dict):
            self.last_play = {str(k): float(v) for k, v in last.items() if isinstance(v, (int, float))}

    def record_play(self, track_id: str) -> None:
        self.plays[track_id] = self.plays.get(track_id, 0) + 1
        self.last_play[track_id] = time.time()
        self._dirty = True
        if len(self.plays) > MAX_TRACKED:
            self._prune_ranking()

    def _prune_ranking(self) -> None:
        """Keep the top half by play count; the ranking is a cache, not a ledger."""
        keep = sorted(self.plays.items(), key=lambda item: item[1], reverse=True)[: MAX_TRACKED // 2]
        keep_ids = {track_id for track_id, _ in keep}
        self.plays = dict(keep)
        self.last_play = {k: v for k, v in self.last_play.items() if k in keep_ids}

    def count(self, track_id: str) -> int:
        return self.plays.get(track_id, 0)

    def score(self, track_id: str, *, accessed_at: float, half_life_hours: float) -> float:
        plays = float(self.plays.get(track_id, 0))
        if accessed_at <= 0:
            return plays
        hours = max(0.0, (time.time() - accessed_at) / 3600.0)
        if hours <= 0:
            hours = 0.01
        if half_life_hours <= 0:
            return plays + 1.0
        return plays + 2.0 ** (half_life_hours / hours)

    def flush(self, *, force: bool = False) -> None:
        now = time.time()
        if not self._dirty and not force:
            return
        if not force and now - self._last_flush < FLUSH_INTERVAL:
            return
        self._last_flush = now
        self._dirty = False
        payload = {"version": 1, "plays": self.plays, "last_play": self.last_play}
        directory = os.path.dirname(self.path) or "."
        try:
            fd, tmp = tempfile.mkstemp(dir=directory, prefix=".usage-", suffix=".json")
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, separators=(",", ":"))
            os.replace(tmp, self.path)
        except OSError as exc:
            log.warning("could not persist usage ranking: %s", exc)


@dataclass(frozen=True)
class Eviction:
    path: str
    track_id: str
    size: int
    reason: str


def plan_eviction(
    files: list[tuple[str, int, float, str]],
    *,
    usage: Usage,
    max_bytes: int,
    ttl_seconds: float,
    half_life_hours: float,
    now: float,
    protected: set[str],
    target_ratio: float = 0.85,
) -> list[Eviction]:
    """Decide what to delete. Pure function: no I/O, so it is unit-testable.

    ``files`` are ``(path, size, mtime, track_id)``. ``protected`` are ids with a
    live listener or a running transcode — those are never evicted.
    """
    planned: list[Eviction] = []
    remaining = [item for item in files if item[3] not in protected]

    # Pass 1: age. Expired files go regardless of how popular they were.
    cutoff = now - ttl_seconds
    fresher: list[tuple[str, int, float, str]] = []
    for item in remaining:
        path, size, mtime, track_id = item
        if mtime < cutoff:
            planned.append(Eviction(path, track_id, size, "expired"))
        else:
            fresher.append(item)

    total = sum(item[1] for item in fresher)
    if total <= max_bytes:
        return planned

    # Pass 2: pressure. Lowest score first, until back under target_ratio.
    floor = int(max_bytes * target_ratio)
    ranked = sorted(
        fresher,
        key=lambda item: usage.score(item[3], accessed_at=item[2], half_life_hours=half_life_hours),
    )
    for path, size, _mtime, track_id in ranked:
        if total <= floor:
            break
        planned.append(Eviction(path, track_id, size, "pressure"))
        total -= size
    return planned
