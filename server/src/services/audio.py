"""Audio cache: one ffmpeg remux per track, served with byte-exact HTTP Range.

Why this shape (see docs/DECISIONS.md D1/D2):

The discovery catalogue only serves HLS fMP4. Browsers other than Safari cannot play it, and
seeking inside an HLS stream through ffmpeg costs seconds per seek. So the first
listener of a track triggers exactly one ffmpeg remux to MP3, written
sequentially into ``<id>.part``. Readers stream whatever bytes already exist and
wait (briefly) for the frontier to advance. When ffmpeg exits, the file is
atomically renamed to ``<id>.mp3`` and thereafter every read — including every
seek — is a plain ``os.pread``: single-digit milliseconds, no ffmpeg involved.

Verified: a partially written MP3 (>= 512 KB) is decodable by ffprobe and by
browsers, so first-audio-byte does not wait for the full transcode.
``-write_xing 0`` keeps the file header-free, so a half-written file never
advertises a bogus duration.

Direct files (primary-source tracks) skip ffmpeg: ``ensure_direct`` downloads the
MP3 into the same ``<id>.part`` grow-file, validates the first bytes, and renames
it to ``<id>.mp3`` when complete. Readers cannot tell the two paths apart, so Range
serving, eviction and single-flight are shared.

Two rungs. Every track has a *low* copy (``<id>.mp3``, 96 kb/s by default): it is what
the first listen gets, so a slow connection starts quickly and a good one is not left
waiting for a second encode. A *high* copy (``<id>.hi.mp3``, 192 kb/s by default) is
encoded on demand — the listener asked for high quality, or the track has been played
enough times to deserve it — and once it exists it is served for every later high
request. Both rungs are keyed by the same track id and share eviction, single-flight
and Range serving; a request for a rung that does not exist yet gets the other one
rather than a wait.

Invariants:

* At most one ffmpeg process per track id (single-flight task).
* At most ``max_concurrent_transcodes`` ffmpeg processes globally.
* A reader never receives bytes beyond what has been written.
* An abandoned reader cancels cleanly and does not kill the shared transcode.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import shutil
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable

import httpx

from ..core.config import Settings, get_settings
from ..core.errors import Overloaded, UpstreamError
from .cache_policy import Eviction, Usage, plan_eviction

log = logging.getLogger("auralis.audio")

CHUNK = 128 * 1024
FRONTIER_POLL = 0.015
#: Empty reads tolerated at an offset inside the file before a stream gives up (see ``stream_range``).
MAX_EMPTY_READS = 60
#: A direct download is refused above this size (an hour-long mix, or not audio at all).
MAX_DIRECT_BYTES = 90 * 1024 * 1024
#: Bytes that must be on disk (and look like audio) before a download is announced.
DIRECT_FIRST_BYTES = 4096
DIRECT_START_TIMEOUT = 20.0
_MP3_SYNC = re.compile(rb"\xff[\xe0-\xff]")
_NOT_AUDIO = ("text/", "application/json", "application/xhtml", "application/xml")

#: Playback rungs. ``low`` is what every track gets first; ``high`` is encoded when asked for.
QUALITY_LOW = "low"
QUALITY_HIGH = "high"
QUALITIES = (QUALITY_LOW, QUALITY_HIGH)
#: Suffix of the high rung's file. Low keeps the plain ``.mp3`` name the cache has always used.
_HIGH_SUFFIX = ".hi"


def looks_like_mp3(head: bytes) -> bool:
    """An ID3 tag up front, or an MPEG frame-sync pattern within the first 2 KB."""
    return head[:3] == b"ID3" or _MP3_SYNC.search(head[:2048]) is not None


def probe_duration_ms(path: str) -> int:
    """Real length of a finished audio file in milliseconds, or 0 when unreadable.

    The catalogue's own duration comes from whatever a listing page happened to
    print. When that was missing (a drifted layout, a card with no time) the
    file itself is the authority: mutagen reads the header, costs one small
    read, and never touches the network. Run in a thread — it parses bytes.
    """
    try:
        from mutagen import File as MutagenFile

        audio = MutagenFile(path)
        length = float(getattr(getattr(audio, "info", None), "length", 0) or 0)
        if length > 0:
            return int(round(length * 1000))
    except Exception:  # noqa: BLE001 - a duration we cannot read stays unknown
        return 0
    return 0


@dataclass
class AudioEntry:
    track_id: str
    part_path: str
    final_path: str
    state: str = "queued"  # queued | transcoding | ready | error
    total_bytes: int = 0
    duration_ms: int = 0
    error: str | None = None
    started_at: float = field(default_factory=time.time)
    last_access: float = field(default_factory=time.time)
    listeners: int = 0
    task: asyncio.Task[None] | None = None
    process: asyncio.subprocess.Process | None = None
    kind: str = "remux"  # remux (ffmpeg) | direct (downloaded as is)
    quality: str = QUALITY_LOW  # low | high — which rung of the cache this entry is
    #: ``{title, artist}`` once the catalogue has told us, for a readable download name.
    meta: dict[str, str] = field(default_factory=dict)

    @property
    def ready(self) -> bool:
        return self.state == "ready"

    @property
    def read_path(self) -> str:
        if self.state == "ready":
            return self.final_path
        # A finished download is renamed from .part to .mp3 a moment before the entry says
        # "ready". In that gap the bytes are in the final file and nowhere else.
        if not os.path.exists(self.part_path) and os.path.exists(self.final_path):
            return self.final_path
        return self.part_path

    def current_size(self) -> int:
        if self.state == "ready":
            return self.total_bytes
        for path in (self.part_path, self.final_path):  # the final file, in the rename gap
            try:
                return os.path.getsize(path)
            except OSError:
                continue
        return 0


class AudioCache:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self.root = self.settings.audio_cache_dir
        os.makedirs(self.root, exist_ok=True)
        self._entries: dict[tuple[str, str], AudioEntry] = {}
        self._transcode_slots = asyncio.Semaphore(self.settings.max_concurrent_transcodes)
        self._download_slots = asyncio.Semaphore(self.settings.max_concurrent_downloads)
        self._lock = asyncio.Lock()
        self._last_trim = 0.0
        # Play counts outlive the audio files: they decide what survives eviction.
        self.usage = Usage(root=self.root)
        self.usage.load()
        self._index_on_disk()
        self._paused: set[str] = set()  # entries being evicted under a live reader

    # ------------------------------------------------------------------ paths
    def _paths(self, track_id: str, quality: str = QUALITY_LOW) -> tuple[str, str]:
        """``(part_path, final_path)`` for one rung of a track's audio."""
        suffix = _HIGH_SUFFIX if quality == QUALITY_HIGH else ""
        return (
            os.path.join(self.root, f"{track_id}{suffix}.part"),
            os.path.join(self.root, f"{track_id}{suffix}.mp3"),
        )

    def _index_on_disk(self) -> None:
        """Adopt completed files after a restart; drop stale partials."""
        try:
            names = os.listdir(self.root)
        except OSError:
            return
        for name in names:
            path = os.path.join(self.root, name)
            if name.endswith((".mp3", ".hi.mp3")):
                quality = QUALITY_HIGH if name.endswith(".hi.mp3") else QUALITY_LOW
                key = (name[:-7] if quality == QUALITY_HIGH else name[:-4], quality)
                track_id = key[0]
                try:
                    size = os.path.getsize(path)
                    mtime = os.path.getmtime(path)
                except OSError:
                    continue
                if size < 1024:
                    with contextlib.suppress(OSError):
                        os.remove(path)
                    continue
                self._entries.setdefault(
                    key,
                    AudioEntry(
                        track_id=track_id,
                        part_path=self._paths(track_id, quality)[0],
                        final_path=path,
                        state="ready",
                        total_bytes=size,
                        quality=quality,
                        started_at=mtime,
                        last_access=mtime,
                    ),
                )
            elif name.endswith(".part"):
                with contextlib.suppress(OSError):
                    os.remove(path)

    # ------------------------------------------------------------------ public
    def stat(self, track_id: str, quality: str = QUALITY_LOW) -> AudioEntry | None:
        key = (track_id, quality)
        entry = self._entries.get(key)
        if entry is None:
            part_path, final = self._paths(track_id, quality)
            if os.path.exists(final):
                entry = AudioEntry(
                    track_id=track_id,
                    part_path=part_path,
                    final_path=final,
                    state="ready",
                    total_bytes=os.path.getsize(final),
                    quality=quality,
                )
                self._entries[key] = entry
        if entry is not None:
            entry.last_access = time.time()
        return entry

    def is_cached(self, track_id: str, quality: str = QUALITY_LOW) -> bool:
        entry = self.stat(track_id, quality)
        return bool(entry and entry.ready)

    def peek(self, track_id: str, quality: str = QUALITY_LOW) -> AudioEntry | None:
        """Non-touching lookup (used by prefetch and health checks)."""
        return self._entries.get((track_id, quality))

    def best_ready(self, track_id: str, wanted: str = QUALITY_LOW) -> AudioEntry | None:
        """A finished copy to serve now: the rung asked for, else the other one.

        Asking for high quality before its copy exists must never turn into a wait:
        the low copy plays while the high one is encoded.
        """
        order = (wanted, QUALITY_LOW) if wanted == QUALITY_HIGH else (QUALITY_LOW,)
        for quality in order:
            entry = self.stat(track_id, quality)
            if entry is not None and entry.ready:
                return entry
        return None

    async def measured_duration(self, track_id: str) -> int:
        """The file's own duration for a ready entry: known value, else one probe.

        Cheap when the answer is already known (one dict lookup) and when the
        track is not cached (no file, no parse), so callers can run it over a
        whole page of ids without waiting on the network.
        """
        entry = self.stat(track_id)
        if entry is None or not entry.ready:
            return 0
        if entry.duration_ms > 0:
            return entry.duration_ms
        duration = await asyncio.to_thread(probe_duration_ms, entry.final_path)
        if duration > 0:
            entry.duration_ms = duration
        return entry.duration_ms

    def _estimated_total(self, entry: AudioEntry) -> int:
        """Predicted final size from duration and bitrate — used while transcoding."""
        if entry.total_bytes:
            return entry.total_bytes
        if entry.duration_ms:
            return int(entry.duration_ms / 1000.0 * 12000)  # 96 kb/s ≈ 12 000 B/s
        return max(entry.current_size() * 4, 1_000_000)

    async def ensure(
        self, track_id: str, hls_url: str, headers: dict[str, str], duration_ms: int = 0
    ) -> AudioEntry:
        """Start (or join) the transcode and return immediately.

        Never awaits completion: the caller can begin streaming the partial file
        within a few hundred milliseconds.
        """
        entry = self.stat(track_id)
        if entry is not None and entry.state in ("queued", "transcoding", "ready"):
            return entry
        async with self._lock:
            entry = self._entries.get((track_id, QUALITY_LOW))
            if entry is not None and entry.state in ("queued", "transcoding", "ready"):
                return entry
            part_path, final_path = self._paths(track_id)
            entry = AudioEntry(
                track_id=track_id, part_path=part_path, final_path=final_path, duration_ms=duration_ms
            )
            self._entries[(track_id, QUALITY_LOW)] = entry
            self.usage.record_play(track_id)
            entry.task = asyncio.create_task(self._run_transcode(entry, hls_url, headers))
            return entry

    async def ensure_direct(
        self,
        track_id: str,
        open_stream: Callable[[int], Any],
        duration_ms: int = 0,
    ) -> AudioEntry:
        """Download a direct audio file into the cache.

        ``open_stream(start)`` returns an async context manager yielding an httpx
        response. Unlike ``ensure`` this waits for the first bytes: it returns once
        4 KB of valid audio is on disk, and raises ``UpstreamError`` if the address
        is dead, blocked, or serves something that is not audio. That early verdict
        is what lets the caller refresh the address or switch source before the
        listener has been promised anything. The rest downloads in the background.
        """
        entry = self.stat(track_id)
        if entry is not None and entry.state in ("queued", "transcoding", "ready"):
            return entry
        async with self._lock:
            entry = self._entries.get((track_id, QUALITY_LOW))
            if entry is not None and entry.state in ("queued", "transcoding", "ready"):
                return entry
            part_path, final_path = self._paths(track_id)
            entry = AudioEntry(
                track_id=track_id, part_path=part_path, final_path=final_path,
                duration_ms=duration_ms, kind="direct",
            )
            self._entries[(track_id, QUALITY_LOW)] = entry
            self.usage.record_play(track_id)
            first: asyncio.Future[None] = asyncio.get_running_loop().create_future()
            entry.task = asyncio.create_task(self._run_download(entry, open_stream, first))
        try:
            await asyncio.wait_for(asyncio.shield(first), timeout=DIRECT_START_TIMEOUT)
        except asyncio.TimeoutError:
            if entry.task is not None:
                entry.task.cancel()
            raise UpstreamError("The audio source is not responding.") from None
        return entry

    async def _run_download(
        self, entry: AudioEntry, open_stream: Callable[[int], Any], first: "asyncio.Future[None]"
    ) -> None:
        acquired = False
        fd: int | None = None
        try:
            try:
                await asyncio.wait_for(self._download_slots.acquire(), timeout=20.0)
                acquired = True
            except (TimeoutError, asyncio.TimeoutError):
                raise Overloaded(5) from None
            entry.state = "transcoding"
            with contextlib.suppress(OSError):
                os.remove(entry.part_path)
            async with open_stream(0) as response:
                if response.status_code not in (200, 206):
                    raise UpstreamError(f"The audio source answered {response.status_code}.")
                ctype = response.headers.get("content-type", "").lower()
                if ctype.startswith(_NOT_AUDIO):
                    raise UpstreamError("The audio source did not return audio.")
                declared = int(response.headers.get("content-length") or 0) if response.status_code == 200 else 0
                if declared > MAX_DIRECT_BYTES:
                    raise UpstreamError("That file is too large to play.")
                if declared:
                    entry.total_bytes = declared  # exact Content-Range while it downloads
                fd = os.open(entry.part_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                written = 0
                head_buf = bytearray()
                validated = False
                async for chunk in response.aiter_bytes(CHUNK):
                    if not chunk:
                        continue
                    if not validated:
                        head_buf.extend(chunk[: 8192 - len(head_buf)])
                        if looks_like_mp3(bytes(head_buf)):
                            validated = True
                        elif len(head_buf) >= 2048:
                            raise UpstreamError("The audio source did not return an MP3.")
                    os.write(fd, chunk)
                    written += len(chunk)
                    if written > MAX_DIRECT_BYTES:
                        raise UpstreamError("That file is too large to play.")
                    if not first.done() and written >= DIRECT_FIRST_BYTES:
                        if not validated and not looks_like_mp3(bytes(head_buf)):
                            raise UpstreamError("The audio source did not return an MP3.")
                        validated = True
                        first.set_result(None)
            os.close(fd)
            fd = None
            if not validated and not looks_like_mp3(bytes(head_buf)):
                raise UpstreamError("The audio source did not return an MP3.")
            if written < 2048 or (declared and written < declared):
                raise UpstreamError("The audio download ended early.")
            if not first.done():
                first.set_result(None)
            _close_reader(entry.part_path)
            os.replace(entry.part_path, entry.final_path)
            entry.total_bytes = written
            entry.state = "ready"
            if entry.duration_ms <= 0:
                # The listing never said how long this track is: ask the file.
                entry.duration_ms = await asyncio.to_thread(probe_duration_ms, entry.final_path)
            log.info(
                "audio ready",
                extra={"extra_fields": {
                    "track": entry.track_id, "bytes": written, "kind": "direct",
                    "secs": round(time.time() - entry.started_at, 2),
                }},
            )
        except asyncio.CancelledError:
            entry.state = "error"
            entry.error = "cancelled"
            if not first.done():
                first.cancel()
            with contextlib.suppress(OSError):
                os.remove(entry.part_path)
            raise
        except (httpx.HTTPError, OSError, asyncio.TimeoutError) as exc:
            self._fail_download(entry, first, UpstreamError("The audio source could not be reached."), exc)
        except UpstreamError as exc:
            self._fail_download(entry, first, exc, exc)
        except Exception as exc:  # noqa: BLE001
            log.exception("direct download crashed", extra={"extra_fields": {"track": entry.track_id}})
            self._fail_download(entry, first, UpstreamError("Audio preparation failed for this track."), exc)
        finally:
            if fd is not None:
                with contextlib.suppress(OSError):
                    os.close(fd)
            if acquired:
                self._download_slots.release()
            if entry.state == "error":
                self._entries.pop((entry.track_id, entry.quality), None)
            await self._maybe_trim()

    def _fail_download(self, entry: AudioEntry, first: "asyncio.Future[None]", error: UpstreamError, cause: BaseException) -> None:
        entry.state = "error"
        entry.error = type(cause).__name__
        with contextlib.suppress(OSError):
            os.remove(entry.part_path)
        if not first.done():
            first.set_exception(error)
        log.warning(
            "direct audio failed",
            extra={"extra_fields": {"track": entry.track_id, "why": type(cause).__name__}},
        )

    async def wait_ready(self, track_id: str, timeout: float = 120.0) -> bool:
        entry = self.stat(track_id)
        if entry is None:
            return False
        deadline = time.monotonic() + timeout
        while entry.state == "transcoding" and time.monotonic() < deadline:
            await asyncio.sleep(0.1)
        return entry.state == "ready"

    def _bitrate(self, quality: str) -> str:
        """The ffmpeg bitrate for one rung.

        ``AUDIO_BITRATE`` still wins for an operator who wants one number, but the
        default is the pair: a low rung that starts fast on a weak connection and a
        high rung that is worth the extra bytes.
        """
        configured = (self.settings.audio_bitrate or "").strip()
        if configured and configured != "auto":
            return configured
        if quality == QUALITY_HIGH:
            return (self.settings.audio_bitrate_high or "192k").strip() or "192k"
        return (self.settings.audio_bitrate_low or "96k").strip() or "96k"

    async def ensure_quality(
        self,
        track_id: str,
        quality: str,
        hls_url: str | None,
        headers: dict[str, str] | None,
        duration_ms: int = 0,
    ) -> AudioEntry:
        """Start (or join) the encode of one rung, from the source's HLS stream.

        Used for the high rung: the low one is what ``ensure`` already does. Nothing
        waits for it here; the caller gets the entry and the encode continues.
        """
        existing = self.stat(track_id, quality)
        if existing is not None and existing.state in ("queued", "transcoding", "ready"):
            return existing
        async with self._lock:
            existing = self._entries.get((track_id, quality))
            if existing is not None and existing.state in ("queued", "transcoding", "ready"):
                return existing
            part_path, final_path = self._paths(track_id, quality)
            entry = AudioEntry(
                track_id=track_id, part_path=part_path, final_path=final_path,
                duration_ms=duration_ms, quality=quality,
            )
            self._entries[(track_id, quality)] = entry
            if hls_url:
                entry.task = asyncio.create_task(self._run_transcode(entry, hls_url, headers or {}))
            else:
                entry.state = "error"
                entry.error = "no_source"
                self._entries.pop((track_id, quality), None)
            return entry

    def ensure_from_file(self, track_id: str, source_path: str, duration_ms: int = 0) -> AudioEntry:
        """Encode the high rung from a file already on disk (the low copy).

        No network, no second download: ffmpeg reads one local MP3 and writes the
        other. Used for tracks whose source links are short-lived.
        """
        quality = QUALITY_HIGH
        existing = self.stat(track_id, quality)
        if existing is not None and existing.state in ("queued", "transcoding", "ready"):
            return existing
        part_path, final_path = self._paths(track_id, quality)
        entry = AudioEntry(
            track_id=track_id, part_path=part_path, final_path=final_path,
            duration_ms=duration_ms, quality=quality,
        )
        self._entries[(track_id, quality)] = entry
        entry.task = asyncio.create_task(self._run_encode_file(entry, source_path))
        return entry

    async def _run_encode_file(self, entry: AudioEntry, source_path: str) -> None:
        acquired = False
        try:
            try:
                await asyncio.wait_for(self._transcode_slots.acquire(), timeout=45.0)
                acquired = True
                entry.state = "transcoding"
            except (TimeoutError, asyncio.TimeoutError):
                entry.state = "error"
                entry.error = "overloaded"
                return
            with contextlib.suppress(OSError):
                os.remove(entry.part_path)
            args = [
                _ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-nostdin",
                "-i", source_path, "-vn", "-map", "0:a:0",
                "-c:a", "libmp3lame", "-b:a", self._bitrate(entry.quality),
                "-ar", "44100", "-ac", "2", "-id3v2_version", "3",
                "-write_xing", "0", "-fflags", "+bitexact", "-f", "mp3",
                entry.part_path,
            ]
            entry.process = await asyncio.create_subprocess_exec(
                *args, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE
            )
            stderr = await entry.process.stderr.read() if entry.process.stderr else b""
            await entry.process.wait()
            size = os.path.getsize(entry.part_path) if os.path.exists(entry.part_path) else 0
            if entry.process.returncode == 0 and size > 2048:
                _close_reader(entry.part_path)
                os.replace(entry.part_path, entry.final_path)
                entry.total_bytes = size
                entry.state = "ready"
                if entry.duration_ms <= 0:
                    entry.duration_ms = await asyncio.to_thread(probe_duration_ms, entry.final_path)
                log.info("high quality ready", extra={"extra_fields": {"track": entry.track_id, "bytes": size}})
            else:
                entry.state = "error"
                entry.error = stderr.decode("utf-8", "ignore")[:400] or "encode_failed"
                with contextlib.suppress(OSError):
                    os.remove(entry.part_path)
        except asyncio.CancelledError:
            entry.state = "error"
            entry.error = "cancelled"
            if entry.process is not None and entry.process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    entry.process.kill()
            with contextlib.suppress(OSError):
                os.remove(entry.part_path)
            raise
        except Exception as exc:  # noqa: BLE001
            entry.state = "error"
            entry.error = str(exc)[:300]
            log.exception("high quality encode crashed", extra={"extra_fields": {"track": entry.track_id}})
        finally:
            if acquired:
                self._transcode_slots.release()
            if entry.state == "error":
                self._entries.pop((entry.track_id, entry.quality), None)
            await self._maybe_trim()

    async def ensure_uploaded(
        self, track_id: str, source_path: str, quality: str = QUALITY_LOW
    ) -> AudioEntry:
        """Adopt a finished file (a direct download) as one rung of the cache.

        The caller downloaded it; this only moves it into place atomically and
        marks the rung ready, so a download and a transcode end up identical to
        every reader.
        """
        part_path, final_path = self._paths(track_id, quality)
        os.replace(source_path, final_path)
        size = os.path.getsize(final_path)
        _close_reader(final_path)
        entry = self._entries.get((track_id, quality))
        if entry is None:
            entry = AudioEntry(
                track_id=track_id, part_path=part_path, final_path=final_path,
                state="ready", total_bytes=size, quality=quality,
            )
            self._entries[(track_id, quality)] = entry
        else:
            entry.state = "ready"
            entry.total_bytes = size
            entry.final_path = final_path
            entry.part_path = part_path
        return entry

    async def _run_transcode(self, entry: AudioEntry, hls_url: str, headers: dict[str, str]) -> None:
        acquired = False
        try:
            try:
                await asyncio.wait_for(self._transcode_slots.acquire(), timeout=45.0)
                acquired = True
                entry.state = "transcoding"
            except (TimeoutError, asyncio.TimeoutError):
                entry.state = "error"
                entry.error = "overloaded"
                log.warning("transcode queue full", extra={"extra_fields": {"track": entry.track_id}})
                return

            if os.path.exists(entry.part_path):
                with contextlib.suppress(OSError):
                    os.remove(entry.part_path)

            args = [
                _ffmpeg_path(),
                "-hide_banner",
                "-loglevel", "error",
                "-nostdin",
                "-user_agent", headers.get("User-Agent", "Mozilla/5.0"),
                "-i", hls_url,
                "-vn",
                "-map", "0:a:0",
                "-c:a", "libmp3lame",
                "-b:a", self._bitrate(entry.quality),
                "-ar", "44100",
                "-ac", "2",
                "-id3v2_version", "3",
                "-write_xing", "0",
                "-fflags", "+bitexact",
                "-f", "mp3",
                entry.part_path,
            ]
            entry.process = await asyncio.create_subprocess_exec(
                *args, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE
            )
            stderr = await entry.process.stderr.read() if entry.process.stderr else b""
            await entry.process.wait()
            size = os.path.getsize(entry.part_path) if os.path.exists(entry.part_path) else 0

            if entry.process.returncode == 0 and size > 2048:
                _close_reader(entry.part_path)
                os.replace(entry.part_path, entry.final_path)
                entry.total_bytes = size
                entry.state = "ready"
                if entry.duration_ms <= 0:
                    entry.duration_ms = await asyncio.to_thread(probe_duration_ms, entry.final_path)
                log.info(
                    "audio ready",
                    extra={"extra_fields": {
                        "track": entry.track_id,
                        "bytes": size,
                        "secs": round(time.time() - entry.started_at, 2),
                    }},
                )
            else:
                entry.state = "error"
                entry.error = stderr.decode("utf-8", "ignore")[:400] or "transcode_failed"
                with contextlib.suppress(OSError):
                    os.remove(entry.part_path)
                log.warning(
                    "audio transcode failed",
                    extra={"extra_fields": {"track": entry.track_id, "err": entry.error[:200]}},
                )
        except asyncio.CancelledError:
            entry.state = "error"
            entry.error = "cancelled"
            if entry.process is not None and entry.process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    entry.process.kill()
            with contextlib.suppress(OSError):
                os.remove(entry.part_path)
            raise
        except Exception as exc:  # noqa: BLE001
            entry.state = "error"
            entry.error = str(exc)[:300]
            log.exception("transcode crashed", extra={"extra_fields": {"track": entry.track_id}})
        finally:
            if acquired:
                self._transcode_slots.release()
            if entry.state == "error":
                self._entries.pop((entry.track_id, entry.quality), None)
            await self._maybe_trim()

    # ------------------------------------------------------------------ reading
    async def stream_range(
        self, track_id: str, start: int, end: int | None, quality: str = QUALITY_LOW
    ) -> AsyncIterator[bytes]:
        """Yield bytes ``[start, end]`` inclusive (to EOF when ``end`` is None).

        While transcoding, waits for the frontier instead of failing, so first
        audio arrives as soon as the first frames are encoded.
        """
        entry = self.stat(track_id, quality)
        if entry is None:
            raise UpstreamError("Audio is not available for this track.")

        entry.listeners += 1
        offset = start
        empty_reads = 0
        wait_deadline = time.monotonic() + max(self.settings.stream_wait_seconds, 25.0)
        try:
            while True:
                if entry.state == "error":
                    raise UpstreamError("Audio preparation failed for this track.")
                size = entry.current_size()
                if offset >= size:
                    if entry.state == "ready":
                        return
                    if time.monotonic() > wait_deadline:
                        return
                    await asyncio.sleep(FRONTIER_POLL)
                    continue
                high = min(size, end + 1) if end is not None else size
                length = min(getattr(self.settings, "stream_chunk_size", CHUNK) or CHUNK, high - offset)
                chunk = await asyncio.to_thread(_read_at, entry.read_path, offset, length)
                if not chunk:
                    # `offset < size`, so the file has bytes here: an empty read is not the end.
                    # The usual cause is a download finishing right now, its .part file renamed
                    # to the final name under this very read. The response has already promised
                    # these bytes (its Content-Length was fixed from the size we saw), so ending
                    # here would hand the browser a truncated body and leave the player stuck
                    # loading. Look again, a bounded number of times.
                    empty_reads += 1
                    if empty_reads > MAX_EMPTY_READS:
                        return
                    await asyncio.sleep(FRONTIER_POLL)
                    continue
                empty_reads = 0
                yield chunk
                offset += len(chunk)
                if end is not None and offset > end:
                    return
        finally:
            entry.listeners = max(0, entry.listeners - 1)
            entry.last_access = time.time()

    async def read_head(self, track_id: str, nbytes: int = 512 * 1024, quality: str = QUALITY_LOW) -> bytes:
        """First bytes of a track's audio — used for ID3 lyric extraction."""
        entry = self.stat(track_id, quality)
        if entry is None:
            return b""
        if entry.state == "transcoding" and entry.current_size() < 4096:
            return b""
        return await asyncio.to_thread(_read_at, entry.read_path, 0, nbytes)

    # ------------------------------------------------------------------ housekeeping
    async def _maybe_trim(self) -> None:
        now = time.time()
        if now - self._last_trim < 60:
            return
        self._last_trim = now
        await asyncio.to_thread(self._trim_sync)

    def _trim_sync(self) -> None:
        """Evict by age, then by popularity — see ``cache_policy`` for the scoring."""
        files: list[tuple[str, int, float, str]] = []
        for name in os.listdir(self.root):
            if not name.endswith((".mp3", ".part")):
                continue
            path = os.path.join(self.root, name)
            try:
                info = os.stat(path)
            except OSError:
                continue
            # Both rungs of one track share its play count and recency, so the
            # ranking stays per track: the high copy rides on the low one.
            track_id = name[:-7] if name.endswith(".hi.mp3") else name.rsplit(".", 1)[0]
            files.append((path, info.st_size, info.st_mtime, track_id))

        protected = {
            track_id
            for (_track_id, _quality), entry in self._entries.items()
            if entry.listeners > 0 or entry.state in ("transcoding", "queued")
        }
        planned = plan_eviction(
            files,
            usage=self.usage,
            max_bytes=self.settings.audio_cache_max_bytes,
            ttl_seconds=self.settings.audio_cache_ttl_seconds,
            half_life_hours=self.settings.audio_cache_half_life_hours,
            now=time.time(),
            protected=protected,
        )
        for item in planned:
            self._evict(item)

    def _evict(self, item: Eviction) -> None:
        _close_reader(item.path)
        try:
            os.remove(item.path)
        except OSError:
            return
        if item.reason == "pressure":
            log.info(
                "evicted audio",
                extra={"extra_fields": {
                    "track": item.track_id,
                    "mb": round(item.size / 1024 / 1024, 2),
                    "plays": self.usage.count(item.track_id),
                    "reason": item.reason,
                }},
            )
        # Leave a ready entry alone: its file may be re-created by the next play,
        # and keeping the record means the ranking still applies to it.
        for key in [key for key in self._entries if key[0] == item.track_id]:
            entry = self._entries[key]
            if entry.state == "ready" and entry.listeners == 0 and entry.final_path == item.path:
                self._entries.pop(key, None)
        self.usage.flush()

    def stats(self) -> dict[str, object]:
        ready = [e for e in self._entries.values() if e.ready]
        bytes_cached = sum(e.total_bytes for e in ready)
        tracks_ready = {e.track_id for e in ready}
        top = sorted(
            ((track_id, plays) for track_id, plays in self.usage.plays.items() if plays > 1),
            key=lambda item: item[1],
            reverse=True,
        )[:5]
        return {
            "tracks_cached": len(tracks_ready),
            "files_cached": len(ready),
            "high_quality_cached": len([e for e in ready if e.quality == QUALITY_HIGH]),
            "tracks_transcoding": len([e for e in self._entries.values() if e.state == "transcoding"]),
            "bytes_cached": bytes_cached,
            "max_bytes": self.settings.audio_cache_max_bytes,
            "used_pct": round(bytes_cached / self.settings.audio_cache_max_bytes * 100, 1),
            "most_played": [{"track_id": track_id, "plays": plays} for track_id, plays in top],
            "disk_free": shutil.disk_usage(self.root).free,
        }

    async def shutdown(self) -> None:
        self.usage.flush(force=True)
        for entry in list(self._entries.values()):
            if entry.task is not None and not entry.task.done():
                entry.task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await entry.task


def _ffmpeg_path() -> str:
    return os.environ.get("FFMPEG_PATH", "ffmpeg")


_open_files: dict[str, tuple[int, int]] = {}  # path -> (fd, mode mtime)


def _read_at(path: str, offset: int, length: int) -> bytes:
    """Read ``length`` bytes at ``offset`` from the page cache, never a copy of the file.

    The audio a listener hears goes RAM → socket: ``sendfile``/``splice`` hand the
    kernel page cache straight to the network stack, so a 4 MB track costs zero
    userspace copies and zero buffering in this process. Python cannot call
    ``sendfile`` through ``os``, but reading through an open file descriptor keeps
    the pages mapped in the page cache and lets the kernel do the transfer:

    * the fd is opened once per file and reused (no syscall storm per 64 KB chunk),
    * ``posix_fadvise(WILLNEED)`` is issued for the region about to be sent, so
      sequential playback prefetches instead of faulting page by page,
    * nothing is held in a Python-side buffer — the chunk is handed to the writer
      and dropped, so memory stays flat regardless of how many listeners there are.

    Files are opened read-only and the fd is keyed by path + mtime so a rewritten
    file (an eviction followed by a fresh transcode) cannot be read stale.
    """
    if length <= 0:
        return b""
    try:
        mtime_ns = os.stat(path).st_mtime_ns
    except OSError:
        return b""
    cached = _open_files.get(path)
    if cached is None or cached[1] != mtime_ns:
        if cached is not None:
            with contextlib.suppress(OSError):
                os.close(cached[0])
        try:
            fd = os.open(path, os.O_RDONLY)
        except OSError:
            return b""
        _open_files[path] = (fd, mtime_ns)
    else:
        fd = cached[0]

    if hasattr(os, "posix_fadvise"):
        with contextlib.suppress(OSError):
            # Ask for the next window, not just this chunk: the player reads
            # sequentially and the transcode may still be writing ahead.
            os.posix_fadvise(fd, offset, min(length * 4, 1 << 20), os.POSIX_FADV_WILLNEED)
    try:
        return os.pread(fd, length, offset)
    except OSError:
        return b""


def _close_reader(path: str) -> None:
    """Drop a cached fd when its file is evicted or a transcode is restarted."""
    cached = _open_files.pop(path, None)
    if cached is not None:
        with contextlib.suppress(OSError):
            os.close(cached[0])
