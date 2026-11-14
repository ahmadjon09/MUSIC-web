"""Song recognition by audio fingerprint.

Browser clip (webm/ogg/mp4) → ffmpeg normalise (mono 44.1 kHz m4a) → fingerprint
service → map the match back onto the catalogue so the user can play it at once.

Nothing is stored: the upload lives in a temp directory for the duration of the
request and both the raw and normalised files are removed in ``finally``.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import tempfile
import time
from typing import Any

from ..core.config import Settings, get_settings
from ..core.errors import InvalidRequest, UpstreamError
from ..core.logging import safe_reason

log = logging.getLogger("auralis.recognize")


class Recognizer:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._semaphore = asyncio.Semaphore(2)

    async def identify(self, payload: bytes, content_type: str) -> dict[str, Any]:
        if not payload:
            raise InvalidRequest("Empty audio clip.")
        if len(payload) > self.settings.recognize_max_bytes:
            raise InvalidRequest("That clip is too large. Record 8–10 seconds.")

        async with self._semaphore:
            tmpdir = tempfile.mkdtemp(prefix="auralis-rec-")
            try:
                suffix = _suffix_for(content_type)
                raw_path = os.path.join(tmpdir, f"clip{suffix}")
                with open(raw_path, "wb") as handle:
                    handle.write(payload)
                prepared = os.path.join(tmpdir, "clip.m4a")
                duration = await asyncio.to_thread(
                    self._normalise, raw_path, prepared, tmpdir
                )
                if duration < self.settings.recognize_min_seconds:
                    raise InvalidRequest("That clip is too short to identify. Try 8 seconds.")
                if duration > self.settings.recognize_max_seconds:
                    raise InvalidRequest("That clip is too long. Keep it under 15 seconds.")

                started = time.perf_counter()
                match = await self._fingerprint(prepared)
                elapsed = time.perf_counter() - started
                if not match:
                    return {"matched": False, "elapsed_ms": int(elapsed * 1000), "result": None}
                return {"matched": True, "elapsed_ms": int(elapsed * 1000), "result": match}
            finally:
                shutil.rmtree(tmpdir, ignore_errors=True)

    # ------------------------------------------------------------------ ffmpeg
    def _normalise(self, src: str, dst: str, tmpdir: str) -> float:
        import subprocess

        cmd = [
            os.environ.get("FFMPEG_PATH", "ffmpeg"),
            "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            "-i", src,
            "-vn", "-ac", "1", "-ar", "44100",
            "-t", str(int(self.settings.recognize_max_seconds)),
            dst,
        ]
        result = subprocess.run(cmd, capture_output=True, timeout=60)
        if result.returncode != 0 or not os.path.exists(dst):
            # Some browsers hand us a codec ffmpeg dislikes; try a permissive pass.
            result = subprocess.run(
                [os.environ.get("FFMPEG_PATH", "ffmpeg"), "-hide_banner", "-loglevel", "error",
                 "-nostdin", "-y", "-f", "webm", "-i", src, "-vn", "-ac", "1", "-ar", "44100",
                 "-t", str(int(self.settings.recognize_max_seconds)), dst],
                capture_output=True, timeout=60,
            )
            if result.returncode != 0:
                raise InvalidRequest("That audio format could not be read. Try again.")
        return self._probe_duration(dst)

    @staticmethod
    def _probe_duration(path: str) -> float:
        import subprocess

        result = subprocess.run(
            [os.environ.get("FFPROBE_PATH", "ffprobe"), "-v", "error",
             "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
            capture_output=True, text=True, timeout=20,
        )
        try:
            return float(result.stdout.strip())
        except (TypeError, ValueError):
            return 0.0

    # ------------------------------------------------------------------ fingerprint
    async def _fingerprint(self, path: str) -> dict[str, Any] | None:
        def _blocking() -> dict[str, Any] | None:
            from shazamio import Shazam as FingerprintClient

            async def _inner() -> dict[str, Any] | None:
                client = FingerprintClient()
                try:
                    return await client.recognize(path)
                finally:
                    with _suppress_all():
                        await client.close() if hasattr(client, "close") else None

            return asyncio.run(_inner())

        try:
            raw = await asyncio.wait_for(asyncio.to_thread(_blocking), timeout=20.0)
        except TimeoutError as exc:
            raise UpstreamError("Recognition timed out. Try again.") from exc
        except Exception as exc:  # noqa: BLE001 - the client raises heterogeneous errors
            log.warning("fingerprint error", extra={"extra_fields": {"err": safe_reason(exc)}})
            raise UpstreamError("Recognition is temporarily unavailable.") from exc
        return _shape(raw)


class _suppress_all:
    def __enter__(self) -> None:
        return None

    def __exit__(self, *exc: object) -> bool:
        return True


def _shape(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    if not raw:
        return None
    track = raw.get("track") or {}
    if not track.get("title"):
        return None
    images = track.get("images") or {}
    metadata = {item.get("title"): item.get("text") for item in (track.get("sections") or [{}])[0].get("metadata", []) if item}
    return {
        "title": track.get("title"),
        "artist": track.get("subtitle"),
        "cover_url": images.get("coverart") or images.get("coverarthq"),
        "background_url": images.get("background"),
        "key": track.get("key"),
        "album": metadata.get("Album"),
        "released": metadata.get("Released"),
        "genre": (track.get("genres") or {}).get("primary"),
    }


def _suffix_for(content_type: str) -> str:
    mapping = {
        "audio/webm": ".webm",
        "audio/ogg": ".ogg",
        "audio/mp4": ".m4a",
        "audio/mpeg": ".mp3",
        "audio/wav": ".wav",
        "video/webm": ".webm",
    }
    base = (content_type or "").split(";")[0].strip().lower()
    return mapping.get(base, ".webm")
