"""Streaming proxy with full HTTP Range support, plus the recognition endpoint."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response, StreamingResponse

from ..core.errors import InvalidRequest, NotFound, Overloaded, RateLimited, StreamLinkInvalid, UpstreamError
from ..core.security import verify_stream_link
from ..models.schemas import RecognitionResponse, RecognitionResult, Track
from ..services.catalog.ids import validate_track_id
from ..services.artwork import sign_remote
from .deps import CatalogDep, ClientDep, ServicesDep, require_origin_header

log = logging.getLogger("auralis.stream")

router = APIRouter()

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_MIN_BLOCK_BYTES = 96 * 1024
_DEFAULT_BLOCK_BYTES = 384 * 1024  # ~15 s at 160 kbps MP3
_MAX_BLOCK_BYTES = 1024 * 1024
# Keep a larger playback buffer between Range requests. The first byte still streams
# immediately; fewer follow-up requests reduce audible stalls on slow connections.
_CHUNK_SECONDS = 15


_QUALITY_PARAM = re.compile(r"^(low|high)$")


def _rung(q: str) -> str:
    """A `q=` selector that can only mean one of the two rungs."""
    return "high" if _QUALITY_PARAM.match((q or "").strip().lower() or "low") and q.strip().lower() == "high" else "low"


def _stream_block_bytes(entry: Any, total: int) -> int:
    """Target byte window for about 15 seconds, limiting follow-up Range requests."""
    duration_ms = int(getattr(entry, "duration_ms", 0) or 0)
    if duration_ms >= 5_000 and total > 0:
        bytes_per_sec = total / (duration_ms / 1000.0)
        return max(_MIN_BLOCK_BYTES, min(_MAX_BLOCK_BYTES, int(bytes_per_sec * _CHUNK_SECONDS)))
    return _DEFAULT_BLOCK_BYTES


def parse_range(header: str | None, size: int | None) -> tuple[int, int | None] | None:
    """Parse a single byte range into (start, end_inclusive|None).

    Returns ``None`` for an unparseable/unsatisfiable range so the caller can
    answer 416. Multi-range requests are treated as unsatisfiable (serving the
    whole file is also allowed by RFC 9110, but a 416 is simpler and correct for
    a media element that never sends them).
    """
    if not header:
        return None
    match = _RANGE_RE.match(header.strip())
    if not match:
        return None
    start_raw, end_raw = match.group(1), match.group(2)
    if start_raw == "" and end_raw == "":
        return None
    if start_raw == "":
        try:
            suffix = int(end_raw)
        except ValueError:
            return None
        if size is None or suffix <= 0:
            return None
        return max(0, size - suffix), size - 1
    try:
        start = int(start_raw)
    except ValueError:
        return None
    if size is not None and start >= size:
        return None
    end: int | None = None
    if end_raw != "":
        try:
            end = int(end_raw)
        except ValueError:
            return None
        if end < start:
            return None
    return start, end


@router.get("/stream/{track_id}")
async def stream(
    request: Request,
    services: ServicesDep,
    catalog: CatalogDep,
    track_id: str,
    s: str = "",
    exp: str = "",
    sig: str = "",
    q: str = "low",
) -> Response:
    """Serve MP3 bytes for a track, honouring Range.

    Authorisation is the signed link itself: ``sig`` covers track id, session id
    and expiry, so the URL cannot be edited, shared beyond its expiry, or reused
    after the session ends. ``<audio>`` cannot send custom headers, which is why
    this endpoint does not use the session header like the JSON endpoints do.

    ``q`` picks the rung: ``high`` is the 192 kb/s copy when it exists, and the
    low copy otherwise, so a stale link never turns into an error.
    """
    track_id = validate_track_id(track_id)
    verify_stream_link(services.settings, track_id, s, exp, sig)
    quality = _rung(q)

    if services.settings.require_session and s not in services.sessions._sessions:  # noqa: SLF001
        raise StreamLinkInvalid("Stream link belongs to an ended session.")

    link_key = s or "open"
    if not services.stream_concurrency.acquire(link_key):
        raise RateLimited(5, "Too many simultaneous streams. Close one player first.")

    handed_off = False
    try:
        services.stream_limiter.check(f"stream:{link_key}", cost=0.2)

        entry = services.audio.stat(track_id, quality)
        if quality == "high" and (entry is None or entry.state == "error"):
            ready_high = services.audio.best_ready(track_id, "high")
            if ready_high is not None and ready_high.quality == "high":
                entry = ready_high
            else:
                quality = "low"
                entry = services.audio.stat(track_id, quality)
        if entry is None or entry.state == "error":
            # ``ensure_audio`` picks the cheapest route for the track (direct file,
            # or the HLS remux) and falls back between sources without telling us.
            entry = await catalog.ensure_audio(services.audio, track_id)
            quality = "low"
        elif quality == "high" and not entry.ready and not services.audio.is_cached(track_id, "high"):
            # A high rung that is still encoding streams its own frontier; one that
            # nobody started falls back to the low copy that is already there.
            low = services.audio.best_ready(track_id, "low")
            if low is not None:
                entry, quality = low, "low"

        # Wait for the first encoded frames. A track still queued behind the
        # transcode semaphore fails fast with 503 + Retry-After rather than
        # holding the connection open and pretending to stream.
        guard = asyncio.get_running_loop().time() + services.settings.stream_wait_seconds
        while entry.current_size() < 8_192 and entry.state in ("queued", "transcoding"):
            if asyncio.get_running_loop().time() > guard:
                break
            await asyncio.sleep(0.015)

        if entry.state == "error":
            raise UpstreamError("Audio preparation failed for this track.")
        if entry.current_size() == 0:
            raise Overloaded(3)

        is_ready = entry.ready
        total = entry.total_bytes if is_ready else services.audio._estimated_total(entry)  # noqa: SLF001
        block_bytes = _stream_block_bytes(entry, total)
        range_header = request.headers.get("range")
        # Media3 treats the end of an open-ended seek response as the end of the recording.
        continuous = request.headers.get("x-kyum-range") == "continuous"
        available = entry.current_size()

        headers: dict[str, str] = {
            "Content-Type": "audio/mpeg",
            "Accept-Ranges": "bytes",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
        }

        if is_ready:
            # Keep the browser windowed, but let native seeks read through to EOF.
            if range_header:
                parsed = parse_range(range_header, total)
                if parsed is None:
                    return Response(
                        status_code=416,
                        headers={"Content-Range": f"bytes */{total}", "Accept-Ranges": "bytes"},
                    )
                start, requested_end = parsed
                if requested_end is None:
                    end = total - 1 if continuous else min(total - 1, start + block_bytes - 1)
                else:
                    end = min(total - 1, requested_end, start + _MAX_BLOCK_BYTES - 1)
                status = 206
                headers["Content-Range"] = f"bytes {start}-{end}/{total}"
                if not continuous:
                    headers["X-Auralis-Chunk-Seconds"] = str(_CHUNK_SECONDS)
            else:
                start, end = 0, total - 1
                status = 200
            headers["Content-Length"] = str(end - start + 1)
            headers["Cache-Control"] = "private, max-age=300"
            body = services.audio.stream_range(track_id, start, end if end < total - 1 else None, quality)
        else:
            # Still downloading / transcoding. Stream 5-second blocks so playback starts at once.
            known_total = entry.total_bytes if entry.total_bytes > 0 else 0
            if range_header:
                parsed = parse_range(range_header, known_total or None)
                if parsed is None:
                    err_headers = {"Accept-Ranges": "bytes"}
                    if known_total:
                        err_headers["Content-Range"] = f"bytes */{known_total}"
                    return Response(status_code=416, headers=err_headers)
                start, requested_end = parsed
                deadline = asyncio.get_running_loop().time() + services.settings.stream_wait_seconds
                while entry.current_size() <= start and entry.state in ("queued", "transcoding"):
                    if asyncio.get_running_loop().time() > deadline:
                        raise Overloaded(2)
                    await asyncio.sleep(0.015)
                if entry.state == "error":
                    raise UpstreamError("Audio preparation failed for this track.")
                available = entry.current_size()
                if available <= start:
                    if entry.state in ("queued", "transcoding"):
                        raise Overloaded(2)
                    err_headers = {"Accept-Ranges": "bytes"}
                    if entry.total_bytes > 0:
                        err_headers["Content-Range"] = f"bytes */{entry.total_bytes}"
                    elif available > 0:
                        err_headers["Content-Range"] = f"bytes */{available}"
                    return Response(status_code=416, headers=err_headers)
                if known_total:
                    if continuous and requested_end is None:
                        cap_end = known_total - 1
                    else:
                        cap_end = min(known_total - 1, start + block_bytes - 1)
                    end = cap_end if requested_end is None else min(requested_end, cap_end)
                    headers["Content-Range"] = f"bytes {start}-{end}/{known_total}"
                    headers["Content-Length"] = str(end - start + 1)
                else:
                    cap_end = min(available - 1, start + block_bytes - 1)
                    end = cap_end if requested_end is None else min(requested_end, cap_end)
                    headers["Content-Range"] = f"bytes {start}-{end}/{max(total, end + 1)}"
                    headers["Content-Length"] = str(end - start + 1)
                if not continuous:
                    headers["X-Auralis-Chunk-Seconds"] = str(_CHUNK_SECONDS)
                status = 206
                headers["Cache-Control"] = "no-store"
                body = services.audio.stream_range(track_id, start, end, quality)
            else:
                status = 200
                if known_total:
                    headers["Content-Length"] = str(known_total)
                headers["Cache-Control"] = "no-store"
                body = services.audio.stream_range(track_id, 0, None, quality)
        handed_off = True

        async def _wrapped() -> Any:
            try:
                async for chunk in body:
                    yield chunk
            finally:
                services.stream_concurrency.release(link_key)

        return StreamingResponse(_wrapped(), status_code=status, headers=headers, media_type="audio/mpeg")
    finally:
        if not handed_off:
            services.stream_concurrency.release(link_key)


@router.get("/download/{track_id}")
async def download(
    services: ServicesDep,
    catalog: CatalogDep,
    track_id: str,
    s: str = "",
    exp: str = "",
    sig: str = "",
    q: str = "low",
) -> Response:
    """The whole track as one attachment, under a filename a person can read.

    Same signed link and same session check as ``/stream``; the difference is the
    response: no Range, the whole (finished) file, and ``Content-Disposition``.
    A track that is not encoded yet is prepared first rather than served as a
    half-written file, because a partial download is not a smaller download.
    """
    track_id = validate_track_id(track_id)
    verify_stream_link(services.settings, track_id, s, exp, sig)
    if services.settings.require_session and s not in services.sessions._sessions:  # noqa: SLF001
        raise StreamLinkInvalid("Stream link belongs to an ended session.")
    if services.blocklist.blocks(track_id):
        raise NotFound("Track not found.")

    quality = _rung(q)
    track = await catalog.get_track(track_id)
    name = {
        "title": str(track.get("title") or ""),
        "artist": str((track.get("artist") or {}).get("username") or ""),
    }
    entry = services.audio.best_ready(track_id, quality)
    if entry is None:
        entry = await catalog.ensure_audio(services.audio, track_id)
        if entry.state != "ready" and not await services.audio.wait_ready(track_id, timeout=90.0):
            raise Overloaded(5)
        entry = services.audio.stat(track_id)
    if entry is None or not entry.ready:
        raise Overloaded(5)
    # The rung actually served, not the one asked for; the low copy is a valid answer.
    serving = entry.quality

    filename = _download_name(track_id, serving, name)
    body = services.audio.stream_range(track_id, 0, None, quality)
    return StreamingResponse(
        body,
        media_type="audio/mpeg",
        headers={
            "Content-Type": "audio/mpeg",
            "Content-Length": str(entry.total_bytes),
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
            "X-Auralis-Quality": serving,
            "X-Content-Type-Options": "nosniff",
        },
    )


def _download_name(track_id: str, quality: str, meta: dict[str, str]) -> str:
    """``artist - title [high].mp3`` when the track is known, the id otherwise.

    Safe in a header: path separators, quotes and control characters collapse to
    spaces, and the result stays ASCII so no client has to guess an encoding.
    """
    stem = f"{meta.get('artist', '')} - {meta.get('title', '')}".strip(" -") or track_id
    safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", stem)
    safe = safe.encode("ascii", "ignore").decode().strip() or track_id
    return f"{safe[:120]} [{quality}].mp3"


@router.get("/stream/{track_id}/status", response_model=dict)
async def stream_status(services: ServicesDep, track_id: str) -> dict[str, Any]:
    """Cheap readiness probe used by the player's buffering UI."""
    track_id = validate_track_id(track_id)
    entry = services.audio.peek(track_id)
    if entry is None:
        return {"state": "absent", "available_bytes": 0, "total_bytes": 0}
    return {
        "state": entry.state,
        "available_bytes": entry.current_size(),
        "total_bytes": entry.total_bytes or services.audio._estimated_total(entry),  # noqa: SLF001
    }


@router.post("/recognize", response_model=RecognitionResponse, dependencies=[Depends(require_origin_header)])
async def recognize(
    request: Request,
    services: ServicesDep,
    client: ClientDep,
    catalog: CatalogDep,
) -> RecognitionResponse:
    """Identify a short clip, then find it in the catalogue.

    The answer has three parts: ``result`` (what the song is), ``primary`` (the best
    playable copy of it) and ``matches`` (at least five more relevant tracks to show
    beneath it: other uploads, more by the artist, then related music).
    """
    session = client.session

    ctype = request.headers.get("content-type", "application/octet-stream")
    declared = int(request.headers.get("content-length") or 0)
    if declared > services.settings.recognize_max_bytes:
        raise InvalidRequest("That clip is too large. Record 8–10 seconds.")

    services.recognize_limiter.check(f"sid:{session.sid}")
    services.recognize_limiter.check(f"ip:{session.fingerprint[:12]}", cost=0.5)

    body = await request.body()
    if not body:
        raise InvalidRequest("No audio was uploaded.")
    if len(body) > services.settings.recognize_max_bytes:
        raise InvalidRequest("That clip is too large. Record 8–10 seconds.")

    outcome = await services.recognizer.identify(body, ctype)
    if not outcome["matched"]:
        return RecognitionResponse(matched=False, elapsed_ms=int(outcome.get("elapsed_ms", 0)))

    # The fingerprint service's cover and backdrop addresses never reach the browser:
    # they are re-issued as signed paths on this server, like every other image.
    shaped = dict(outcome["result"])
    for key in ("cover_url", "background_url"):
        if shaped.get(key):
            shaped[key] = sign_remote(str(shaped[key]), services.settings.session_secret)
    result = RecognitionResult(**shaped)
    primary: Track | None = None
    matches: list[Track] = []
    try:
        top, rest = await catalog.recognition_matches(result.artist, result.title, genre=result.genre, want=5)
        primary = Track(**top) if top else None
        matches = [Track(**item) for item in rest]
    except Exception:  # noqa: BLE001 - a catalogue hiccup must not fail recognition
        log.warning("catalogue mapping failed", extra={"extra_fields": {"q": (result.title or "")[:60]}})

    return RecognitionResponse(
        matched=True,
        elapsed_ms=int(outcome.get("elapsed_ms", 0)),
        result=result,
        primary=primary,
        matches=matches,
    )
