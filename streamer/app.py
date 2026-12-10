"""Auralis Streamer — FastAPI application with the Gradio status page mounted at "/".

This file is the Space entrypoint (``app_file: app.py`` in README.md, Gradio
SDK). The Space runs ``python app.py``; the ``__main__`` block at the bottom
starts the single uvicorn server on port 7860, which serves both the streamer
(/stream/{id}, /healthz) and the mounted Gradio status page (/).

The contract is byte-for-byte the one the catalogue API signs and the old Rust
implementation served (``rust/streamer/`` in this repository is that reference
implementation):

* ``GET /stream/{track_id}?s=<sid>&exp=<unix>&sig=<b64url_nopad HMAC-SHA256>``
  with ``sig = HMAC-SHA256(SESSION_SECRET, "stream:{track_id}:{sid}:{exp}")``
  — the same scheme as ``server/src/core/security.py:stream_signature``.
* Single-range ``Range`` only (``bytes=a-b`` / ``bytes=a-`` / ``bytes=-n``);
  everything else is 416, never a guess.
* Local byte cache filled in the background; a cache hit never touches the API.
* Errors are ``{"error": {"code", "message"}}``; /healthz reports cache stats.

Run locally:   SESSION_SECRET=dev-secret ORIGIN_BASE=http://127.0.0.1:7860 python app.py
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Iterable, Optional

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse, Response, StreamingResponse

VERSION = "0.3.0"
log = logging.getLogger("streamer.app")


# ZeroGPU: `spaces` must be imported before gradio — its __init__ refuses to
# load into a half-initialised gradio, and importing it installs the launch
# patch + torch patching the Spaces runtime expects. The package only exists
# inside the Spaces builder/runtime, hence the guard: everywhere else the
# decorator degrades to identity. (`gradio` is imported later, inside
# _mount_status_page(), so this import always precedes it.)
try:
    import spaces

    _gpu = spaces.GPU(duration=10)
except Exception:  # noqa: BLE001 - local/test environments have no spaces pkg
    def _gpu(fn):  # type: ignore[no-redef]
        return fn


@_gpu
def gpu_probe() -> str:
    """The @spaces.GPU function ZeroGPU's startup check looks for.

    Decorating registers it in ``spaces.zero.decorator.decorated_cache`` at
    import time — the cache the startup report below is built from. The
    streamer itself is CPU-only; the probe only reports readiness.
    """
    return "GPU: ZeroGPU ready"


def report_zero_gpu_startup() -> bool:
    """Send the ZeroGPU startup report if running on ZeroGPU hardware.

    This app never calls ``Blocks.launch()`` — Gradio is mounted on FastAPI and
    served by uvicorn — so the report the patched launch would normally send is
    never sent, and ZeroGPU stops the Space with
    "No @spaces.GPU function detected during startup". Send it explicitly,
    once, right before uvicorn starts. Never raises; a strict no-op off
    ZeroGPU (``SPACES_ZERO_GPU`` unset or the ``spaces`` package absent).
    """
    if os.environ.get("SPACES_ZERO_GPU", "").strip().lower() not in {"1", "t", "true"}:
        return False
    try:
        from spaces import zero

        startup = getattr(zero, "startup", None)
        if startup is None:
            raise AttributeError("spaces.zero.startup is unavailable")
        startup()
    except Exception as exc:  # noqa: BLE001 - a failed report must not kill the process
        log.error("ZeroGPU startup report failed: %s", exc)
        return False
    log.info("ZeroGPU startup report sent")
    return True


def _log_level(raw: str) -> str:
    """A level name from the environment — case-insensitive, invalid → INFO.

    ``logging.basicConfig(level=...)`` raises ``ValueError: Unknown level`` for
    lowercase names on a cold start (the test suite's pre-configured root logger
    masks it), which crashed the Space at boot.
    """
    level = (raw or "INFO").strip().upper()
    return level if level in {"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG", "NOTSET"} else "INFO"


logging.basicConfig(level=_log_level(os.environ.get("LOG_LEVEL", "info")))


# --------------------------------------------------------------------------- #
# configuration — same environment variables as the Rust reference
# --------------------------------------------------------------------------- #
def _env_str(name: str, default: str) -> str:
    value = os.environ.get(name, "")
    value = value.strip()
    return value if value else default


def _env_int(name: str, default: int) -> int:
    try:
        return int(str(os.environ.get(name, "")).strip() or default)
    except ValueError:
        return default


@dataclass(frozen=True)
class Config:
    port: int
    session_secret: str
    origin_base: str
    cache_dir: Path
    cache_max_bytes: int
    cache_ttl_seconds: int
    max_fill_bytes: int
    fill_concurrency: int
    connect_timeout_ms: int
    origin_read_timeout_ms: int = 20_000
    fill_retries: int = 6

    @classmethod
    def from_env(cls) -> "Config":
        session_secret = _env_str("SESSION_SECRET", "")
        if not session_secret:
            raise SystemExit(
                "SESSION_SECRET is not set: stream links cannot be verified without it"
            )
        return cls(
            port=_env_int("PORT", 7860),
            session_secret=session_secret,
            origin_base=(
                _env_str("ORIGIN_BASE", "") or "https://ahmadjon09-jdsa8d.hf.space"
            ).rstrip("/"),
            cache_dir=Path(_env_str("STREAMER_CACHE_DIR", "./stream-cache")),
            cache_max_bytes=_env_int("STREAMER_CACHE_BYTES", 2_000_000_000),
            # Keep completed tracks for at least a week; capacity trimming may
            # evict cold entries earlier when the disk ceiling is reached.
            cache_ttl_seconds=max(7 * 86400, _env_int("STREAMER_CACHE_TTL_SECONDS", 7 * 86400)),
            max_fill_bytes=_env_int("STREAMER_MAX_FILL_BYTES", 90 * 1024 * 1024),
            fill_concurrency=max(1, _env_int("STREAMER_FILL_CONCURRENCY", 4)),
            connect_timeout_ms=max(1_000, _env_int("STREAMER_CONNECT_TIMEOUT_MS", 5_000)),
            # A cold origin answers in a second or two; one that has to transcode a
            # track first can take longer. The read timeout only bounds the wait for
            # the *next* byte, never the whole body, so a healthy stream is unaffected.
            origin_read_timeout_ms=max(2_000, _env_int("STREAMER_ORIGIN_READ_TIMEOUT_MS", 20_000)),
            # A cold miss hits the API while it is still preparing the audio and can
            # answer 503 `overloaded` (Retry-After); the fill keeps trying instead of
            # leaving the track uncached for everyone after that listener.
            fill_retries=max(0, _env_int("STREAMER_FILL_RETRIES", 6)),
        )


# --------------------------------------------------------------------------- #
# auth — byte-for-byte the scheme the API signs with
# --------------------------------------------------------------------------- #
class LinkError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


MALFORMED = LinkError("stream_link_invalid", "Stream link is malformed.")
EXPIRED = LinkError("stream_link_invalid", "Stream link expired. Re-request the track.")
MISMATCH = LinkError("stream_link_invalid", "Stream link signature mismatch.")


class Retryable(Exception):
    """An origin answer worth asking again for: 429/503 (audio still being prepared,
    the API at capacity) or an empty body while it says the file exists."""

    def __init__(self, reason: str, retry_after: float = 1.0) -> None:
        super().__init__(reason)
        self.reason = reason
        self.retry_after = retry_after


def signature(secret: str, track_id: str, sid: str, expires: int) -> str:
    message = f"stream:{track_id}:{sid}:{expires}"
    digest = hmac.new(secret.encode(), message.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def verify(
    secret: str, track_id: str, sid: str, expires: str, sig: str, now: int
) -> None:
    try:
        exp = int(expires)
    except (TypeError, ValueError) as exc:
        raise MALFORMED from exc
    if exp <= now:
        raise EXPIRED
    expected = signature(secret, track_id, sid, exp)
    if not hmac.compare_digest(expected, sig):
        raise MISMATCH


# --------------------------------------------------------------------------- #
# range — one range only, same semantics as the API's parser
# --------------------------------------------------------------------------- #
class RangeError(Exception):
    """Malformed or unsatisfiable Range header (416)."""


def parse_range(header: Optional[str], size: int) -> Optional[tuple[int, int]]:
    """``None`` → whole file (200); ``(start, end)`` inclusive → 206; raise → 416."""
    if header is None:
        return None
    raw = header.strip()
    if not raw.startswith("bytes="):
        raise RangeError()
    spec = raw[len("bytes=") :]
    if "," in spec:
        raise RangeError()  # multi-range: refused, like the API does
    if "-" not in spec:
        raise RangeError()
    start_raw, end_raw = spec.split("-", 1)
    if start_raw.strip() == "":
        try:
            suffix = int(end_raw.strip())
        except ValueError as exc:
            raise RangeError() from exc
        if suffix == 0 or size == 0:
            raise RangeError()
        return (max(0, size - suffix), size - 1)
    try:
        start = int(start_raw.strip())
    except ValueError as exc:
        raise RangeError() from exc
    if size == 0 or start >= size:
        raise RangeError()
    end_raw = end_raw.strip()
    if end_raw == "":
        return (start, size - 1)
    try:
        end = int(end_raw)
    except ValueError as exc:
        raise RangeError() from exc
    if end < start:
        raise RangeError()
    return (start, min(end, size - 1))


# --------------------------------------------------------------------------- #
# cache — one file per track, whitelisted ids, trimmed by age then size
# --------------------------------------------------------------------------- #
class Cache:
    def __init__(self, directory: Path, max_bytes: int, ttl_seconds: int) -> None:
        self.dir = directory
        self.max_bytes = max_bytes
        self.ttl = max(60, ttl_seconds)
        self.dir.mkdir(parents=True, exist_ok=True)

    def path_for(self, track_id: str) -> Optional[Path]:
        """The cache file for `track_id`, or None when the id is not a shape this
        server ever issues — nothing user-supplied reaches the filesystem."""
        issued = (
            0 < len(track_id) <= 64
            and re.fullmatch(r"[A-Za-z0-9]+", track_id) is not None
        )
        if not issued:
            return None
        return self.dir / f"{track_id}.mp3"

    def tmp_for(self, track_id: str) -> Optional[Path]:
        path = self.path_for(track_id)
        return path.with_suffix(".part") if path else None

    @staticmethod
    def size_of(path: Path) -> Optional[int]:
        try:
            size = path.stat().st_size
        except OSError:
            return None
        return size if path.is_file() and size > 0 else None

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
            tmp.replace(final)
        except OSError:
            tmp.unlink(missing_ok=True)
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
                stat = path.stat()
            except OSError:
                continue
            age = now - stat.st_mtime
            if path.suffix == ".part":
                # A fill that died mid-write must not sit on the disk.
                if age > 3600:
                    try:
                        path.unlink()
                        freed += stat.st_size
                    except OSError:
                        pass
                continue
            if age > self.ttl:
                try:
                    path.unlink()
                    freed += stat.st_size
                except OSError:
                    pass
                continue
            finished.append((path, stat.st_size, stat.st_mtime))

        total = sum(size for _, size, _ in finished)
        if total > self.max_bytes:
            finished.sort(key=lambda item: item[2])  # oldest access first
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
        files = 0
        byte_total = 0
        try:
            entries = list(self.dir.iterdir())
        except OSError:
            return (0, 0)
        for path in entries:
            if path.suffix == ".mp3":
                try:
                    stat = path.stat()
                except OSError:
                    continue
                files += 1
                byte_total += stat.st_size
        return (files, byte_total)


# --------------------------------------------------------------------------- #
# process state
# --------------------------------------------------------------------------- #
@dataclass
class AppState:
    cfg: Config
    client: httpx.AsyncClient
    cache: Cache
    fills: set[str] = field(default_factory=set)
    fill_tasks: set[asyncio.Task] = field(default_factory=set)
    fill_slots: asyncio.Semaphore | None = None
    started_at: float = field(default_factory=time.time)
    stream_requests: int = 0
    cache_hits: int = 0
    cache_misses: int = 0

    @classmethod
    def new(cls, cfg: Config) -> "AppState":
        cache = Cache(cfg.cache_dir, cfg.cache_max_bytes, cfg.cache_ttl_seconds)
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(
                None, connect=cfg.connect_timeout_ms / 1000, read=cfg.origin_read_timeout_ms / 1000
            ),
            limits=httpx.Limits(max_connections=32, keepalive_expiry=60.0),
            follow_redirects=False,
            headers={"User-Agent": "streamer/0.3"},
        )
        return cls(
            cfg=cfg,
            client=client,
            cache=cache,
            fill_slots=asyncio.Semaphore(cfg.fill_concurrency),
        )


def error_response(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status, content={"error": {"code": code, "message": message}}
    )


# --------------------------------------------------------------------------- #
# proxy — pass a Range straight through; fill the cache behind the listener's back
# --------------------------------------------------------------------------- #
def forward_query(sid: str, exp: str, sig: str) -> str:
    """Only these parameters are forwarded; anything else in the query is dropped."""
    return f"s={sid}&exp={exp}&sig={sig}"


def origin_url(state: AppState, track_id: str, query: str) -> str:
    return f"{state.cfg.origin_base}/api/v1/stream/{track_id}?{query}"


PASS_THROUGH = (
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "cache-control",
    "x-auralis-chunk-seconds",
    "retry-after",
)


async def forward(
    state: AppState,
    track_id: str,
    query: str,
    range_header: Optional[str],
    *,
    method: str = "GET",
    attempts: int = 4,
) -> Response:
    """Proxy the client's Range request to the origin and stream the answer back.

    The origin answers 503 ``overloaded`` while it is still preparing a cold track,
    and a media element treats any non-audio body as a permanent failure — the
    listener sees "couldn't play" three seconds in and the fill never completes
    either. So a busy origin is retried here (a few seconds at most) and the
    listener is only told the truth when the origin really refuses.
    """
    url = origin_url(state, track_id, query)
    headers = {"Range": range_header} if range_header else None
    delay = 0.5
    origin: Optional[httpx.Response] = None
    for attempt in range(1, attempts + 1):
        try:
            request = state.client.build_request(method, url, headers=headers)
            candidate = await state.client.send(request, stream=True)
        except httpx.TimeoutException as exc:
            # A cold track can take longer than the read timeout to produce its first
            # block; that is the same "still preparing" answer as a 503.
            log.info("origin slow track=%s error=%s attempt=%s", track_id, exc, attempt)
            if attempt >= attempts:
                return error_response(504, "upstream_timeout", "Audio is taking too long to start.")
            await asyncio.sleep(delay)
            delay = min(delay * 2, 4.0)
            continue
        except (httpx.RemoteProtocolError, httpx.ReadError) as exc:
            # Stale keep-alive sockets drop cleanly; retry before surfacing 502.
            log.info("origin transport reset track=%s error=%s attempt=%s", track_id, exc, attempt)
            if attempt >= attempts:
                return error_response(502, "upstream_error", "Audio is not available right now.")
            await asyncio.sleep(delay)
            delay = min(delay * 2, 4.0)
            continue
        except httpx.HTTPError as exc:
            log.warning("origin unreachable track=%s error=%s", track_id, exc)
            return error_response(502, "upstream_error", "Audio is not available right now.")

        status = candidate.status_code
        content_type = candidate.headers.get("content-type", "")
        if status in (429, 503) and not content_type.startswith("audio/"):
            retry_after = _retry_after(candidate.headers.get("retry-after"), delay)
            await candidate.aclose()
            log.info(
                "origin busy track=%s status=%s retry_in=%.1fs attempt=%s",
                track_id, status, retry_after, attempt,
            )
            if attempt >= attempts:
                resp = error_response(
                    503 if status == 503 else 429,
                    "overloaded",
                    "The audio server is busy. Try again in a moment.",
                )
                resp.headers["Retry-After"] = str(int(max(1, round(retry_after))))
                return resp
            await asyncio.sleep(retry_after)
            delay = min(delay * 2, 4.0)
            continue
        origin = candidate
        break

    assert origin is not None
    response_headers = [
        (name, origin.headers[name])
        for name in PASS_THROUGH
        if name in origin.headers
    ]
    if method == "HEAD":
        await origin.aclose()
        return Response(status_code=origin.status_code, headers=dict(response_headers))

    async def body() -> AsyncIterator[bytes]:
        try:
            async for chunk in origin.aiter_raw():
                yield chunk
        finally:
            await origin.aclose()

    return StreamingResponse(
        body(), status_code=origin.status_code, headers=dict(response_headers)
    )


def _retry_after(raw: Optional[str], fallback: float) -> float:
    """Seconds an origin's ``Retry-After`` asks for, clamped to something a
    listener will actually wait through."""
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return fallback
    return min(max(value, 0.25), 8.0)


def start_fill(state: AppState, track_id: str, query: str) -> None:
    """Start filling the cache for `track_id` unless a fill is already running."""
    if track_id in state.fills:
        return  # another fill is already running for this track
    state.fills.add(track_id)
    task = asyncio.create_task(_run_fill(state, track_id, query))
    state.fill_tasks.add(task)
    task.add_done_callback(state.fill_tasks.discard)


async def _run_fill(state: AppState, track_id: str, query: str) -> None:
    assert state.fill_slots is not None
    try:
        async with state.fill_slots:
            try:
                await fill(state, track_id, query)
                # The ceiling and TTL in Config are only real if something enforces them;
                # on a Space with a small disk, an unchecked cache fills the volume and
                # then every write fails. Trim after each fill, off the event loop (it
                # stats the whole directory).
                await asyncio.to_thread(state.cache.trim)
            except Retryable as exc:
                # The origin said "not yet" — the track stays uncached this time, but the
                # next listener's miss asks again. Logged at info: this is expected on a
                # cold start, not an incident.
                log.info("cache fill deferred track=%s reason=%s", track_id, exc.reason)
            except Exception as exc:  # noqa: BLE001 - a failed fill is logged, not fatal
                log.warning("cache fill failed track=%s error=%s", track_id, exc)
    finally:
        state.fills.discard(track_id)


async def fill(state: AppState, track_id: str, query: str) -> None:
    """Pull the whole file from the origin in blocks and commit it locally.

    A cold track is not ready on the origin yet: the API starts its download or
    transcode on this very request and answers 503 ``overloaded`` (with
    ``Retry-After``) until it has a block to give. The fill therefore *waits* for
    the origin instead of giving up — a fill that walks away leaves every later
    listener to hit the same cold path, which is exactly how the streamer's cache
    used to stay empty while the API's own filled up.
    """
    final_path = state.cache.path_for(track_id)
    if final_path is None:
        raise ValueError("bad track id")
    if Cache.size_of(final_path) is not None:
        return  # already filled
    tmp_path = state.cache.tmp_for(track_id)
    if tmp_path is None:
        raise ValueError("bad track id")

    url = origin_url(state, track_id, query)
    offset = 0
    attempts = 0
    delay = 0.5
    tmp_path.unlink(missing_ok=True)
    try:
        with open(tmp_path, "wb") as out:
            while True:
                try:
                    request = state.client.build_request(
                        "GET", url, headers={"Range": f"bytes={offset}-"}
                    )
                    response = await state.client.send(request, stream=True)
                except httpx.TimeoutException as exc:
                    raise Retryable(f"origin slow before {offset}: {exc}", delay) from exc
                except (httpx.RemoteProtocolError, httpx.ReadError) as exc:
                    attempts += 1
                    if attempts > state.cfg.fill_retries:
                        raise Retryable(f"origin reset at {offset}: {exc}", delay) from exc
                    await asyncio.sleep(delay)
                    delay = min(delay * 2, 8.0)
                    continue
                except httpx.HTTPError as exc:
                    raise ValueError(f"origin: {exc}") from exc
                status = response.status_code
                content_type = response.headers.get("content-type", "")
                if status == 416 and offset > 0:
                    total_hint = _content_range_total(response.headers.get("content-range"))
                    await response.aclose()
                    # While transcoding, the origin's Content-Range reports an estimated total
                    # that can exceed the real final byte count; once finished, the next offset
                    # hits 416 with `bytes */<actual_total>`, which means we reached EOF.
                    if total_hint is not None and offset >= total_hint > 0:
                        break
                    raise ValueError(f"origin answered 416 at {offset} (total={total_hint})")
                if not content_type.startswith("audio/"):
                    retry_after = _retry_after(response.headers.get("retry-after"), delay)
                    await response.aclose()
                    if status in (429, 503):
                        attempts += 1
                        if attempts > state.cfg.fill_retries:
                            raise Retryable(f"origin stayed busy ({status}) at {offset}", retry_after)
                        log.info(
                            "fill waiting on origin track=%s offset=%s status=%s retry_in=%.1fs",
                            track_id, offset, status, retry_after,
                        )
                        await asyncio.sleep(retry_after)
                        delay = min(delay * 2, 8.0)
                        continue
                    raise ValueError(f"origin answered {status} with {content_type}")
                attempts = 0
                delay = 0.5
                try:
                    if status == 200:
                        # The origin ignored the range: this body is the whole file.
                        async for chunk in response.aiter_raw():
                            offset += len(chunk)
                            if offset > state.cfg.max_fill_bytes:
                                raise ValueError(f"file of {offset} bytes is too large to cache")
                            out.write(chunk)
                        break
                    if status != 206:
                        raise ValueError(f"origin answered {status}")
                    bounds = _content_range(response.headers.get("content-range"))
                    if bounds is None:
                        raise ValueError("206 without Content-Range")
                    start, end, total = bounds
                    if start != offset:
                        raise ValueError(f"origin skipped from {offset} to {start}")
                    if total > state.cfg.max_fill_bytes:
                        raise ValueError(f"file of {total} bytes is too large to cache")
                    written = 0
                    async for chunk in response.aiter_raw():
                        written += len(chunk)
                        if offset + written > state.cfg.max_fill_bytes:
                            raise ValueError(f"file exceeded {state.cfg.max_fill_bytes} bytes")
                        out.write(chunk)
                    if written == 0:
                        raise Retryable(f"origin sent empty body at {offset}", delay)
                    offset += written
                    if offset >= total:
                        break
                finally:
                    await response.aclose()
        if offset == 0:
            raise ValueError("origin produced no bytes")
        Cache.commit(tmp_path, final_path)
    except BaseException:
        # A failed or cancelled fill leaves no partial behind: the next listener
        # starts from zero instead of resuming into half a file.
        tmp_path.unlink(missing_ok=True)
        raise
    stored = Cache.size_of(final_path) or offset
    log.info("cache fill complete track=%s bytes=%s", track_id, stored)


def _content_range_total(raw: Optional[str]) -> Optional[int]:
    """Extract `total` from `bytes */total` or `bytes start-end/total`."""
    if not raw or not raw.startswith("bytes "):
        return None
    rest = raw[len("bytes ") :]
    if "/" not in rest:
        return None
    _, total_raw = rest.split("/", 1)
    try:
        return int(total_raw)
    except ValueError:
        return None


def _content_range(raw: Optional[str]) -> Optional[tuple[int, int, int]]:
    """`bytes start-end/total` out of a `Content-Range` header."""
    if not raw or not raw.startswith("bytes "):
        return None
    rest = raw[len("bytes ") :]
    if "/" not in rest or "-" not in rest:
        return None
    range_part, total_raw = rest.split("/", 1)
    start_raw, end_raw = range_part.split("-", 1)
    try:
        return (int(start_raw), int(end_raw), int(total_raw))
    except ValueError:
        return None


def file_headers(size: int, window: Optional[tuple[int, int]]) -> list[tuple[str, str]]:
    """Headers a served file always carries."""
    if window is not None:
        start, end = window
        length = end - start + 1
        content_range = f"bytes {start}-{end}/{size}"
    else:
        length = size
        content_range = None
    headers = [
        ("content-type", "audio/mpeg"),
        ("accept-ranges", "bytes"),
        ("content-length", str(length)),
        ("cache-control", "public, max-age=3600"),
        ("x-streamer", "hit"),
    ]
    if content_range is not None:
        headers.append(("content-range", content_range))
    return headers


# --------------------------------------------------------------------------- #
# routes
# --------------------------------------------------------------------------- #
async def _quiesce_gradio(blocks: Any) -> None:
    """Stop Gradio's 1 ms idle queue polling so a free CPU Space stays idle."""
    await asyncio.sleep(2.0)
    queue = getattr(blocks, "_queue", None)
    if queue is not None:
        queue.stopped = True


@asynccontextmanager
async def _lifespan(application: FastAPI) -> AsyncIterator[None]:
    blocks = getattr(application.state, "gradio_blocks", None)
    park_task = asyncio.create_task(_quiesce_gradio(blocks)) if blocks is not None else None
    try:
        yield
    finally:
        if park_task is not None and not park_task.done():
            park_task.cancel()
        state: AppState = application.state.streamer
        for task in list(state.fill_tasks):
            if not task.done():
                task.cancel()
        if state.fill_tasks:
            await asyncio.gather(*state.fill_tasks, return_exceptions=True)
        await state.client.aclose()


def build_app() -> FastAPI:
    application = FastAPI(
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        title="Auralis Streamer",
        lifespan=_lifespan,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "HEAD", "OPTIONS"],
        allow_headers=["Range", "If-Range"],
        expose_headers=[
            "Content-Range",
            "Accept-Ranges",
            "Content-Length",
            "Retry-After",
            "X-Streamer",
            "X-Auralis-Chunk-Seconds",
        ],
    )
    application.state.streamer = AppState.new(Config.from_env())

    @application.api_route("/healthz", methods=["GET", "HEAD"])
    async def healthz(request: Request) -> Response:
        state: AppState = request.app.state.streamer
        tracks, bytes_used = state.cache.stats()
        payload = {
            "status": "ok",
            "version": VERSION,
            "uptime_seconds": max(0, int(time.time() - state.started_at)),
            "stream_requests": state.stream_requests,
            "cache_hits": state.cache_hits,
            "cache_misses": state.cache_misses,
            "cache": {
                "tracks": tracks,
                "bytes": bytes_used,
                "max_bytes": state.cfg.cache_max_bytes,
            },
        }
        if request.method == "HEAD":
            return Response(status_code=200, media_type="application/json")
        return JSONResponse(payload)

    @application.api_route("/stream/{track_id}", methods=["GET", "HEAD"])
    async def stream(track_id: str, request: Request) -> Response:
        state: AppState = request.app.state.streamer

        # An id that was never issued must not reach the filesystem or the origin.
        cached = state.cache.path_for(track_id)
        if cached is None:
            return error_response(404, "not_found", "Track not found.")

        params = request.query_params
        sid, exp, sig = params.get("s"), params.get("exp"), params.get("sig")
        if sid is None or exp is None or sig is None:
            return error_response(403, MALFORMED.code, MALFORMED.message)
        try:
            verify(state.cfg.session_secret, track_id, sid, exp, sig, int(time.time()))
        except LinkError as err:
            return error_response(403, err.code, err.message)

        range_header = request.headers.get("range")
        is_head = request.method == "HEAD"
        if not is_head:
            state.stream_requests += 1

        # Cache hit: the file's own bytes, no origin involved.
        size = Cache.size_of(cached)
        if size is not None:
            if not is_head:
                state.cache_hits += 1
            return await serve_file(cached, size, range_header, head=is_head)

        if not is_head:
            state.cache_misses += 1
        # Cache miss: the listener hears the origin's answer at once while the
        # file fills in the background for everyone after them.
        forwarded = forward_query(sid, exp, sig)
        if not is_head:
            start_fill(state, track_id, forwarded)
        return await forward(
            state, track_id, forwarded, range_header, method=request.method
        )

    _mount_status_page(application)
    return application


async def serve_file(
    path: Path, size: int, range_header: Optional[str], *, head: bool = False
) -> Response:
    try:
        window = parse_range(range_header, size)
    except RangeError:
        return Response(
            status_code=416,
            headers={"Content-Range": f"bytes */{size}", "Accept-Ranges": "bytes"},
        )

    if window is not None:
        start, end = window
        length = end - start + 1
        status = 206
    else:
        start, length = 0, size
        status = 200

    if head:
        return Response(status_code=status, headers=dict(file_headers(size, window)))

    try:
        handle = open(path, "rb")
    except OSError:
        # Evicted between the size check and this open: fail this one request
        # so the next one refills, never serve a short body.
        log.warning("cache file vanished path=%s", path)
        return error_response(502, "upstream_error", "Audio is not available right now.")
    Cache.touch(path)

    def reader() -> Iterable[bytes]:
        with handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(65536, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        reader(), status_code=status, headers=dict(file_headers(size, window))
    )


# --------------------------------------------------------------------------- #
# the Gradio status page (mirrors server/src/status_page.py: one quiet sheet,
# no controls, no queued events — it polls /healthz so the dot tells the truth)
# --------------------------------------------------------------------------- #
SHEET_HTML = """
<div class="streamer-status">
  <style>
    .streamer-status{--bg:#12110f;--s1:#191815;--line:rgba(255,244,224,.075);
      --text:#f5f0e6;--dim:#b9b2a3;--accent:#e8a33d;--ok:#5fa97e;--bad:#e0574b;
      position:fixed;inset:0;background:var(--bg);color:var(--text);
      font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
      display:grid;place-items:center;padding:24px;overflow:auto;z-index:9999}
    .streamer-status *{box-sizing:border-box}
    .sheet{width:100%;max-width:560px;background:var(--s1);border:1px solid var(--line);
      border-radius:16px;padding:40px 40px 32px;position:relative}
    .sheet::before{content:"";position:absolute;inset:0 auto auto 0;width:100%;height:2px;
      background:linear-gradient(90deg,var(--accent),transparent 65%);border-radius:16px 16px 0 0;opacity:.85}
    h1{font-size:22px;margin:0 0 4px;letter-spacing:.2px}
    .sub{color:var(--dim);font-size:13px;margin:0 0 24px}
    .row{display:flex;justify-content:space-between;align-items:center;padding:11px 0;
      border-top:1px solid var(--line);font-size:13.5px}
    .row .k{color:var(--dim)}
    .row .v{font-variant-numeric:tabular-nums}
    .dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--bad);margin-right:7px;vertical-align:1px}
    .dot.ok{background:var(--ok)}
    .route{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;color:var(--accent)}
    .foot{margin-top:22px;color:var(--dim);font-size:12px;line-height:1.55}
  </style>
  <div class="sheet">
    <h1>Auralis Streamer</h1>
    <p class="sub">Range-request audio proxy in front of the catalogue API</p>
    <div class="row"><span class="k">Status</span>
      <span class="v"><span class="dot" id="st-dot"></span><span id="st-state">checking…</span></span></div>
    <div class="row"><span class="k">Cache</span><span class="v" id="st-cache">—</span></div>
    <div class="row"><span class="k">Cached bytes</span><span class="v" id="st-bytes">—</span></div>
    <div class="row"><span class="k">Stream route</span>
      <span class="v route">GET /stream/{id}?s=&lt;sid&gt;&amp;exp=&lt;unix&gt;&amp;sig=&lt;hmac&gt;</span></div>
    <div class="row"><span class="k">Health</span><span class="v route">GET /healthz</span></div>
    <p class="foot">Links are HMAC-SHA256 signed by the API and expire in five
    minutes. This page polls <span class="route">/healthz</span>; the real
    surface is the two routes above.</p>
  </div>
</div>
"""

SHEET_JS = """
async function poll() {
  try {
    const r = await fetch('/healthz', {cache: 'no-store'});
    const j = await r.json();
    const ok = j.status === 'ok';
    document.getElementById('st-dot').className = 'dot' + (ok ? ' ok' : '');
    document.getElementById('st-state').textContent = ok ? 'ok' : 'degraded';
    if (j.cache) {
      document.getElementById('st-cache').textContent = j.cache.tracks + ' tracks';
      document.getElementById('st-bytes').textContent =
        (j.cache.bytes / 1048576).toFixed(1) + ' / ' +
        (j.cache.max_bytes / 1048576).toFixed(0) + ' MB';
    }
  } catch (e) {
    document.getElementById('st-dot').className = 'dot';
    document.getElementById('st-state').textContent = 'unreachable';
  }
}
poll();
setInterval(poll, 10000);
"""


def _mount_status_page(application: FastAPI) -> None:
    """Mount Gradio at '/' after the API routes so it never shadows them."""
    try:
        import gradio as gr

        with gr.Blocks(title="Auralis Streamer", analytics_enabled=False) as blocks:
            gr.HTML(SHEET_HTML, container=False, show_label=False, js_on_load=SHEET_JS)

        gr.mount_gradio_app(
            application,
            blocks,
            path="/",
            show_error=False,
            footer_links=[],
            theme=gr.themes.Base(),
            ssr_mode=False,
            server_port=int(os.environ.get("PORT", "7860")),
        )
        application.state.gradio_blocks = blocks
        log.info("gradio status page mounted at /")
    except Exception as exc:  # noqa: BLE001 - a failed mount must not kill the streamer
        log.warning("gradio mount failed; serving fallback status: %s", str(exc)[:200])

        @application.get("/", include_in_schema=False)
        async def fallback_status() -> PlainTextResponse:
            return PlainTextResponse("Auralis Streamer — see /healthz")


app = build_app()


if __name__ == "__main__":
    import uvicorn

    # ZeroGPU: Blocks.launch() never runs in this process (uvicorn serves the
    # mounted app), so the spaces startup report must be sent explicitly or
    # ZeroGPU stops the Space. No-op off ZeroGPU.
    report_zero_gpu_startup()
    uvicorn.run(
        # The object itself: no second import of this module, one mount.
        app,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "7860")),
        log_level="info",
        proxy_headers=True,
        forwarded_allow_ips="*",
        # A stream that outlives SIGTERM must not hold the port open forever.
        timeout_graceful_shutdown=20,
    )
