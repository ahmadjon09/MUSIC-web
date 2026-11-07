"""Eviction policy and stream reading: the parts that decide what a listener hears."""

from __future__ import annotations

import os
import time

import pytest

from src.services.cache_policy import Usage, plan_eviction

GB = 1024**3


def make_files(tmp_path, specs):
    """specs: (track_id, megabytes, age_hours) -> the tuple shape the planner takes.

    The planner only reads the size it is given, so the files stay small and the
    reported size is what the policy sees. Nothing here allocates the real bytes.
    """
    now = time.time()
    out = []
    for track_id, mb, age_hours in specs:
        path = tmp_path / f"{track_id}.mp3"
        path.write_bytes(b"\0" * 16)
        mtime = now - age_hours * 3600
        os.utime(path, (mtime, mtime))
        out.append((str(path), mb * 1024 * 1024, mtime, track_id))
    return out


class TestEvictionPolicy:
    def test_play_count_beats_recency_for_the_working_set(self, tmp_path) -> None:
        """A track everyone plays must outlive a one-off listened to more recently."""
        usage = Usage(root=str(tmp_path))
        usage.plays = {"favourite": 40, "oneoff": 1}
        files = make_files(tmp_path, [("favourite", 600, 5), ("oneoff", 600, 1)])
        # A short half-life is the "listening session" case: two tracks played in
        # the last few hours, one forty times and one once. Recency must not
        # override that weighting inside a session.
        planned = plan_eviction(
            files,
            usage=usage,
            max_bytes=GB,
            ttl_seconds=24 * 3600,
            half_life_hours=0.25,
            now=time.time(),
            protected=set(),
        )
        evicted = {item.track_id for item in planned}
        assert "oneoff" in evicted
        assert "favourite" not in evicted

    def test_long_half_life_is_dominated_by_freshness(self, tmp_path) -> None:
        """With the default half-life, freshness inside the working window wins.

        This is the intended behaviour, not a bug: 5 hours of silence on the
        favourite means the listener has moved on, and the file that was just
        played is the one that will be seeked in next.
        """
        usage = Usage(root=str(tmp_path))
        usage.plays = {"favourite": 40, "oneoff": 1}
        files = make_files(tmp_path, [("favourite", 600, 5), ("oneoff", 600, 1)])
        planned = plan_eviction(
            files,
            usage=usage,
            max_bytes=GB,
            ttl_seconds=24 * 3600,
            half_life_hours=6.0,
            now=time.time(),
            protected=set(),
        )
        assert [item.track_id for item in planned] == ["favourite"]

    def test_expired_files_go_first_regardless_of_popularity(self, tmp_path) -> None:
        usage = Usage(root=str(tmp_path))
        usage.plays = {"ancient-hit": 500}
        files = make_files(tmp_path, [("ancient-hit", 10, 48), ("fresh", 10, 1)])
        planned = plan_eviction(
            files,
            usage=usage,
            max_bytes=GB,
            ttl_seconds=24 * 3600,
            half_life_hours=6.0,
            now=time.time(),
            protected=set(),
        )
        reasons = {item.track_id: item.reason for item in planned}
        assert reasons.get("ancient-hit") == "expired"
        assert "fresh" not in reasons

    def test_live_listeners_are_never_evicted(self, tmp_path) -> None:
        usage = Usage(root=str(tmp_path))
        files = make_files(tmp_path, [("playing-now", 300, 30), ("idle", 300, 1)])
        planned = plan_eviction(
            files,
            usage=usage,
            max_bytes=GB,
            ttl_seconds=3600,
            half_life_hours=6.0,
            now=time.time(),
            protected={"playing-now"},
        )
        assert {item.track_id for item in planned} == {"idle"}

    def test_pressure_pass_returns_under_the_target_ratio(self, tmp_path) -> None:
        usage = Usage(root=str(tmp_path))
        usage.plays = {f"t{i}": i for i in range(10)}
        files = make_files(tmp_path, [(f"t{i}", 150, 1) for i in range(10)])  # 1.5 GB
        planned = plan_eviction(
            files,
            usage=usage,
            max_bytes=GB,
            ttl_seconds=24 * 3600,
            half_life_hours=6.0,
            now=time.time(),
            protected=set(),
        )
        freed = sum(item.size for item in planned)
        assert freed >= 0.5 * GB - 1
        # The least-played go first.
        evicted = {item.track_id for item in planned}
        assert "t0" in evicted and "t9" not in evicted

    def test_under_ceiling_and_fresh_evicts_nothing(self, tmp_path) -> None:
        usage = Usage(root=str(tmp_path))
        files = make_files(tmp_path, [("a", 10, 1), ("b", 10, 2)])
        planned = plan_eviction(
            files,
            usage=usage,
            max_bytes=GB,
            ttl_seconds=24 * 3600,
            half_life_hours=6.0,
            now=time.time(),
            protected=set(),
        )
        assert planned == []


class TestUsagePersistence:
    def test_ranking_survives_a_restart(self, tmp_path) -> None:
        first = Usage(root=str(tmp_path))
        first.record_play("42")
        first.record_play("42")
        first.record_play("7")
        first.flush(force=True)

        second = Usage(root=str(tmp_path))
        second.load()
        assert second.count("42") == 2
        assert second.count("7") == 1
        assert second.count("never-played") == 0

    def test_corrupt_usage_file_does_not_raise(self, tmp_path) -> None:
        (tmp_path / "usage.json").write_text("{not json")
        usage = Usage(root=str(tmp_path))
        usage.load()  # must stay empty rather than crash the cache
        assert usage.plays == {}

    def test_recency_term_decays(self, tmp_path) -> None:
        usage = Usage(root=str(tmp_path))
        now = time.time()
        recent = usage.score("x", accessed_at=now - 60, half_life_hours=6)
        older = usage.score("x", accessed_at=now - 6 * 3600, half_life_hours=6)
        assert recent > older
        assert older >= 1.0


class TestStreamReading:
    def test_read_at_returns_exact_slices(self, tmp_path) -> None:
        from src.services.audio import _read_at

        path = tmp_path / "t.mp3"
        payload = bytes(range(256)) * 8  # 2 KB
        path.write_bytes(payload)
        assert _read_at(str(path), 0, 10) == payload[:10]
        assert _read_at(str(path), 1000, 24) == payload[1000:1024]
        assert _read_at(str(path), len(payload), 10) == b""

    def test_reader_reuses_the_open_descriptor(self, tmp_path) -> None:
        from src.services import audio as audio_module

        path = tmp_path / "t.mp3"
        path.write_bytes(b"x" * 4096)
        audio_module._read_at(str(path), 0, 16)
        first = audio_module._open_files[str(path)][0]
        audio_module._read_at(str(path), 16, 16)
        assert audio_module._open_files[str(path)][0] == first
        audio_module._close_reader(str(path))
        assert str(path) not in audio_module._open_files

    def test_rewritten_file_is_not_read_stale(self, tmp_path) -> None:
        """An evicted-then-retranscoded track must not serve the old bytes."""
        from src.services.audio import _read_at

        path = tmp_path / "t.mp3"
        path.write_bytes(b"old" * 100)
        assert _read_at(str(path), 0, 3) == b"old"
        time.sleep(0.01)
        path.write_bytes(b"new" * 100)
        os.utime(path, None)
        assert _read_at(str(path), 0, 3) == b"new"
