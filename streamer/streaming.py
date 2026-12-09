"""Signed links, the byte cache, and the connection to the catalogue API.

A cache hit is answered from the local file with no origin involved; a miss
proxies the listener's Range request to the API while the file fills in the
background for everyone after them. `SESSION_SECRET` is shared with the API,
so either side can verify a link the other signed:

    base64url_nopad(HMAC-SHA256(secret, "stream:{track_id}:{sid}:{expires}"))
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import logging
import os
import re
import stat
import time
from pathlib import Path
from typing import Iterator

import httpx
from starlette.responses import JSONResponse, Response, StreamingResponse

from config import Settings

log = logging.getLogger("streamer.streaming")

VERSION = "0.1.0"

# Only these pass from the origin back to the listener, plus x-streamer.
PASS_THROUGH = (
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "cache-control",
    "x-auralis-chunk-seconds",
    "retry-after",
)

_ID_SHAPE = re.compile(r"[A-Za-z0-9]{1,64}")
_UINT = re.compile(r"[0-9]+")


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


# --------------------------------------------------------------------------- #
# signed links
# --------------------------------------------------------------------------- #
class LinkError(Exception):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


MALFORMED = LinkError("Stream link is malformed.")
EXPIRED = LinkError("Stream link expired. Re-request the track.")
MISMATCH = LinkError("Stream link signature mismatch.")


def signature(secret: str, track_id: str, sid: str, expires: int) -> str:
    message = f"stream:{track_id}:{sid}:{expires}"
    digest = hmac.new(secret.encode(), message.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def verify_link(secret: str, track_id: str, sid: str, expires: str, sig: str) -> None:
    """Raise LinkError unless the link is well-formed, unexpired and untampered."""
    try:
        exp = int(expires)
    except (TypeError, ValueError) as exc:
        raise MALFORMED from exc
    if exp <= int(time.time()):
        raise EXPIRED
    expected = signature(secret, track_id, sid, exp)
    if not hmac.compare_digest(expected, sig or ""):
        raise MISMATCH


# --------------------------------------------------------------------------- #
# Range: one range only, same semantics as the API's own parser
# --------------------------------------------------------------------------- #
class Unsatisfiable(Exception):
    """The requested window is malformed or outside the file (416)."""


def parse_range(header: str | None, size: int) -> tuple[int, int] | None:
    """The inclusive byte window, or None to serve the whole file.

    Raises Unsatisfiable for anything the API would answer 416 to: a second
    range, a non-bytes unit, a start past the end, an end before the start.
    """
    if header is None:
        return None
    spec = header.strip()
    if not spec.startswith("bytes="):
        raise Unsatisfiable
    spec = spec[len("bytes="):]
    if "," in spec or "-" not in spec:
        raise Unsatisfiable
    start_raw, _, end_raw = spec.partition("-")
    if not start_raw.strip():
        # Suffix range: the last N bytes.
        if not _UINT.fullmatch(end_raw.strip()):
            raise Unsatisfiable
        suffix = int(end_raw)
        if suffix == 0 or size == 0:
            raise Unsatisfiable
        return (max(size - suffix, 0), size - 1)
    if not _UINT.fullmatch(start_raw.strip()):
        raise Unsatisfiable
    start = int(start_raw)
    if size == 0 or start >= size:
        raise Unsatisfiable
    end_raw = end_raw.strip()
    if not end_raw:
        return (start, size - 1)
    if not _UINT.fullmatch(end_raw):
        raise Unsatisfiable
    end = int(end_raw)
    if end < start:
        raise Unsatisfiable
    return (start, min(end, size - 1))


def _content_range(value: str) -> tuple[int, int, int] | None:
    """`bytes start-end/total` out of a Content-Range header."""
    if not value.startswith("bytes "):
        return None
    span, _, total = value[len("bytes "):].partition("/")
    start_raw, _, end_raw = span.partition("-")
    if not (_UINT.fullmatch(start_raw) and _UINT.fullmatch(end_raw) and _UINT.fullmatch(total)):
        return None
    return (int(start_raw), int(end_raw), int(total))


# --------------------------------------------------------------------------- #
# the byte cache
# --------------------------------------------------------------------------- #
class Cache:
    def __init__(self, directory: Path, max_bytes: int, ttl_seconds: int) -> None:
        self.dir = directory
        self.max_bytes = max_bytes
        self.ttl = max(60, ttl_seconds)
        self.dir.mkdir(parents=True, exist_ok=True)

    def path_for(self, track_id: str) -> Path | None:
        """The cache file for `track_id`, or None for an id shape never issued —
        nothing user-supplied reaches the filesystem."""
        if not _ID_SHAPE.fullmatch(track_id or ""):
            return None
        return self.dir / f"{track_id}.mp3"

    def tmp_for(self, track_id: str) -> Path | None:
        path = self.path_for(track_id)
        return path.with_suffix(".part") if path else None

    @staticmethod
    def size_of(path: Path) -> int | None:
        """Size of a finished file, or None when it is absent (or empty)."""
        try:
            st = path.stat()
        except OSError:
            return None
        return st.st_size if stat.S_ISREG(st.st_mode) and st.st_size > 0 else None

    @staticmethod
    def touch(path: Path) -> None:
        """Record a hit so the trimmer treats this file as recently used."""
        try:
            os.utime(path)
        except OSError:
            pass

    @staticmethod
    def commit(tmp: Path, final: Path) -> None:
        """Move a finished `.part` into place; a file that appeared meanwhile wins."""
        try:
            os.replace(tmp, final)
        except OSError:
            try:
                tmp.unlink()
            except OSError:
                pass
            if not final.exists():
                raise

    def trim(self) -> int:
        """Drop stale partials and old files, then trim to the size ceiling
        (oldest access first). Returns the bytes freed."""
        freed = 0
        now = time.time()
        try:
            entries = list(self.dir.iterdir())
        except OSError:
            return 0
        finished: list[tuple[Path, int, float]] = []
        for path in entries:
            try:
                st = path.stat()
            except OSError:
                continue
            age = now - st.st_mtime
            if path.suffix == ".part":
                # A fill that died mid-write must not sit on the disk.
                if age > 3600:
                    try:
                        path.unlink()
                        freed += st.st_size
                    except OSError:
                        pass
                continue
            if age > self.ttl:
                try:
                    path.unlink()
                    freed += st.st_size
                except OSError:
                    pass
                continue
            finished.append((path, st.st_size, st.st_mtime))

        total = sum(size for _, size, _ in finished)
        if total > self.max_bytes:
            finished.sort(key=lambda entry: entry[2])  # oldest access first
            for path, size, _ in finished:
                if total <= self.max_bytes:
                    break
                try:
                    path.unlink()
                    total -= size
                    freed += size
                except OSError:
                    pass
        return freed

    def stats(self) -> tuple[int, int]:
        """`(files, bytes)` for /healthz."""
        files = 0
        total = 0
        try:
            entries = list(self.dir.iterdir())
        except OSError:
            return (0, 0)
        for path in entries:
            if path.suffix != ".mp3":
                continue
            try:
                st = path.stat()
            except OSError:
                continue
            if stat.S_ISREG(st.st_mode):
                files += 1
                total += st.st_size
        return (files, total)


# --------------------------------------------------------------------------- #
# the service: routes call in, the origin answers out
# --------------------------------------------------------------------------- #
class Streamer:
    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self.cache = Cache(
            settings.cache_dir, settings.cache_max_bytes, settings.cache_ttl_seconds
        )
        self.client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(
                connect=settings.connect_timeout_ms / 1000.0,
                read=None,  # a stream outlives any fixed read timeout
                write=settings.connect_timeout_ms / 1000.0,
                pool=settings.connect_timeout_ms / 1000.0,
            ),
            headers={"user-agent": "streamer/0.1"},
            follow_redirects=False,
        )
        self.fills: set[str] = set()
        self.fill_tasks: set[asyncio.Task] = set()
        self.fill_slots = asyncio.Semaphore(settings.fill_concurrency)

    # -- health ------------------------------------------------------------- #
    def health(self) -> dict:
        tracks, total = self.cache.stats()
        return {
            "status": "ok",
            "version": VERSION,
            "cache": {
                "tracks": tracks,
                "bytes": total,
                "max_bytes": self.settings.cache_max_bytes,
            },
        }

    # -- /stream/{track_id} -------------------------------------------------- #
    async def serve(
        self, track_id: str, sid: str | None, expires: str | None, sig: str | None, range_header: str | None
    ) -> Response:
        # An id that was never issued must not reach the filesystem or the origin.
        cached = self.cache.path_for(track_id)
        if cached is None:
            return error(404, "not_found", "Track not found.")
        if not (sid and expires and sig):
            return error(403, "stream_link_invalid", MALFORMED.message)
        try:
            verify_link(self.settings.session_secret, track_id, sid, expires, sig)
        except LinkError as exc:
            return error(403, "stream_link_invalid", exc.message)

        size = Cache.size_of(cached)
        if size is not None:
            return self.serve_file(cached, size, range_header)

        # Cache miss: the listener hears the origin's answer at once while the
        # file fills in the background for everyone after them.
        self.start_fill(track_id, f"s={sid}&exp={expires}&sig={sig}")
        return await self.forward(track_id, sid, expires, sig, range_header)

    def serve_file(self, path: Path, size: int, range_header: str | None) -> Response:
        try:
            window = parse_range(range_header, size)
        except Unsatisfiable:
            return Response(
                status_code=416,
                headers={"content-range": f"bytes */{size}", "accept-ranges": "bytes"},
            )
        if window is None:
            start, length, status = 0, size, 200
        else:
            start, end = window
            length, status = end - start + 1, 206
        try:
            handle = open(path, "rb")  # noqa: SIM115 - closed by the body generator
        except OSError:
            # Evicted between the size check and this open: fail this one
            # request so the next one refills, never serve a short body.
            log.warning("cache file vanished: %s", path.name)
            return error(502, "upstream_error", "Audio is not available right now.")
        handle.seek(start)
        Cache.touch(path)

        headers = {
            "content-type": "audio/mpeg",
            "accept-ranges": "bytes",
            "content-length": str(length),
            "cache-control": "public, max-age=3600",
            "x-streamer": "hit",
        }
        if window is not None:
            headers["content-range"] = f"bytes {start}-{start + length - 1}/{size}"

        def body() -> Iterator[bytes]:
            try:
                left = length
                while left > 0:
                    chunk = handle.read(min(left, 256 * 1024))
                    if not chunk:
                        break  # shorter than promised: end here, never pad
                    left -= len(chunk)
                    yield chunk
            finally:
                handle.close()

        return StreamingResponse(body(), status_code=status, headers=headers)

    async def forward(
        self, track_id: str, sid: str, expires: str, sig: str, range_header: str | None
    ) -> Response:
        url = f"{self.settings.origin_base}/api/v1/stream/{track_id}?s={sid}&exp={expires}&sig={sig}"
        headers = {"range": range_header} if range_header else None
        try:
            origin = await self.client.send(
                self.client.build_request("GET", url, headers=headers), stream=True
            )
        except httpx.HTTPError:
            log.warning("origin unreachable for %s", track_id)
            return error(502, "upstream_error", "Audio is not available right now.")

        forwarded = {name: origin.headers[name] for name in PASS_THROUGH if name in origin.headers}
        forwarded["x-streamer"] = "miss"

        async def body() -> Iterator[bytes]:
            try:
                async for chunk in origin.aiter_bytes():
                    yield chunk
            finally:
                await origin.aclose()

        return StreamingResponse(body(), status_code=origin.status_code, headers=forwarded)

    # -- background fill ------------------------------------------------------ #
    def start_fill(self, track_id: str, query: str) -> None:
        """Fill the cache for `track_id` unless a fill is already running.

        The request that triggered it has already been proxied, so this never
        delays a listener; a second request for the same track just joins in.
        """
        if track_id in self.fills:
            return
        self.fills.add(track_id)
        task = asyncio.create_task(self._fill_guarded(track_id, query))
        self.fill_tasks.add(task)
        task.add_done_callback(self.fill_tasks.discard)

    async def _fill_guarded(self, track_id: str, query: str) -> None:
        try:
            async with self.fill_slots:
                await self.fill(track_id, query)
        except Exception:
            log.exception("cache fill failed for %s", track_id)
        finally:
            self.fills.discard(track_id)

    async def fill(self, track_id: str, query: str) -> None:
        """Pull the whole file from the origin in blocks (the origin caps
        open-ended ranges, so one request is never the whole file) and commit
        it locally."""
        final = self.cache.path_for(track_id)
        tmp = self.cache.tmp_for(track_id)
        if final is None or tmp is None:
            return
        if Cache.size_of(final) is not None:
            return

        url = f"{self.settings.origin_base}/api/v1/stream/{track_id}?{query}"

        async def download() -> bool:
            """Walk the origin's blocks into `tmp`; False means a refusal to cache."""
            offset = 0
            with open(tmp, "wb") as out:
                while True:
                    async with self.client.stream(
                        "GET", url, headers={"range": f"bytes={offset}-"}
                    ) as response:
                        content_type = response.headers.get("content-type", "")
                        if not content_type.startswith("audio/"):
                            log.warning(
                                "fill refused: origin answered %d with %s",
                                response.status_code,
                                content_type or "no content type",
                            )
                            return False
                        if response.status_code == 200:
                            # The origin ignored the range: this body is the
                            # whole file.
                            async for chunk in response.aiter_bytes():
                                out.write(chunk)
                            return True
                        if response.status_code != 206:
                            log.warning(
                                "fill refused: origin answered %d", response.status_code
                            )
                            return False
                        bounds = _content_range(response.headers.get("content-range", ""))
                        if bounds is None:
                            log.warning("fill refused: 206 without Content-Range")
                            return False
                        start, end, total = bounds
                        if start != offset:
                            log.warning(
                                "fill refused: origin skipped from %d to %d", offset, start
                            )
                            return False
                        if total > self.settings.max_fill_bytes:
                            log.warning(
                                "fill refused: file of %d bytes is too large to cache", total
                            )
                            return False
                        async for chunk in response.aiter_bytes():
                            out.write(chunk)
                        offset = end + 1
                        if offset >= total:
                            out.flush()
                            return True

        try:
            if await download():
                Cache.commit(tmp, final)
            else:
                try:
                    tmp.unlink()
                except OSError:
                    pass
                return
        except Exception:
            try:
                tmp.unlink()
            except OSError:
                pass
            raise
        log.info("cache fill complete: %s (%d bytes)", track_id, Cache.size_of(final) or 0)


async def trim_loop(streamer: Streamer) -> None:
    """Age-then-size trimming in the background, never on a request path."""
    while True:
        await asyncio.sleep(300)
        try:
            freed = await asyncio.to_thread(streamer.cache.trim)
        except Exception:
            log.exception("cache trim failed")
            continue
        if freed:
            log.info("cache trimmed: %d bytes freed", freed)
