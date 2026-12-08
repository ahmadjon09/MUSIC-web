#!/usr/bin/env python3
"""Load-test audio streaming: many concurrent Range requests, one report.

    python3 scripts/load_test.py --base http://127.0.0.1:7861 \
        --concurrency 32 --requests 256

Every worker behaves like its own listener: it opens a session, resolves its own
signed stream URL, warms up with one request, then hammers fixed 64 KB windows
at random offsets — the access pattern of listeners seeking around a track.
Reports throughput, latency percentiles and errors; exits 1 on any error.

`--stream-base` resolves against `--base` but plays from another origin, which
is how the same test targets the streamer while the API stays on the origin:

    python3 scripts/load_test.py --base http://127.0.0.1:7861 \
        --stream-base http://127.0.0.1:7870

Standard library only, so it runs anywhere the server runs: locally, in CI,
against this process or against the streamer.
"""

from __future__ import annotations

import argparse
import json
import random
import statistics
import sys
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit, urlunsplit

WINDOW = 64 * 1024


def call(method: str, url: str, *, headers: dict[str, str] | None = None, body: bytes | None = None, timeout: float = 15.0):
    request = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()


def json_call(method: str, url: str, payload: dict | None = None, headers: dict[str, str] | None = None):
    body = json.dumps(payload).encode() if payload is not None else None
    merged = {"Content-Type": "application/json", **(headers or {})}
    status, _, raw = call(method, url, headers=merged, body=body)
    return status, json.loads(raw or b"{}")


def open_session(base: str) -> str:
    status, session = json_call("POST", f"{base}/api/v1/session", {})
    token = session.get("token", "")
    if status != 200 or not token:
        raise SystemExit(f"session failed (HTTP {status}): {session}")
    return token


def pick_track(base: str, token: str, explicit: str | None) -> str:
    if explicit:
        return explicit
    status, charts = json_call("GET", f"{base}/api/v1/charts?limit=10", headers={"X-Session-Token": token})
    items = charts.get("items") or []
    if status != 200 or not items:
        raise SystemExit(f"no playable track in the chart (HTTP {status}); pass --track <id>")
    return str(items[0]["id"])


def resolve(base: str, token: str, track: str, stream_base: str) -> str:
    status, ticket = json_call(
        "GET", f"{base}/api/v1/resolve/{track}", headers={"X-Session-Token": token}
    )
    if status != 200 or not ticket.get("stream_url"):
        raise SystemExit(f"resolve failed (HTTP {status}): {ticket}")
    stream_url = ticket["stream_url"]
    if stream_url.startswith("/"):
        stream_url = base.rstrip("/") + stream_url
    if stream_base:
        parts = urlsplit(stream_url)
        target = urlsplit(stream_base if "://" in stream_base else f"http://{stream_base}")
        # The streamer's own route is /stream/{id}; the origin's is /api/v1/stream/{id}.
        path = parts.path
        if path.startswith("/api/v1/stream/"):
            path = "/stream/" + path[len("/api/v1/stream/") :]
        stream_url = urlunsplit((target.scheme, target.netloc, path, parts.query, ""))
    return stream_url


def probe_size(stream_url: str) -> int:
    """One open-ended request: the file size from Content-Range or Content-Length."""
    try:
        _, headers, _ = call("GET", stream_url, headers={"Range": "bytes=0-"}, timeout=60.0)
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode(errors="replace")[:300]
        except Exception:  # noqa: BLE001
            pass
        raise SystemExit(f"size probe failed: HTTP {exc.code} from {stream_url} — {body}") from None
    content_range = headers.get("content-range", "")
    if "/" in content_range:
        size = int(content_range.rsplit("/", 1)[1])
        if size:
            return size
    size = int(headers.get("content-length") or 0)
    if not size:
        raise SystemExit("could not determine the track size")
    return size


def worker(base: str, stream_base: str, track: str, total: int, count: int, seed: int, results: list, barrier: threading.Barrier) -> None:
    rng = random.Random(seed)
    try:
        token = open_session(base)
        stream_url = resolve(base, token, track, stream_base)
    except SystemExit as exc:
        results.append((0.0, 0, 0, str(exc)))
        barrier.wait()
        return
    except Exception as exc:  # noqa: BLE001
        results.append((0.0, 0, 0, type(exc).__name__))
        barrier.wait()
        return

    barrier.wait()  # everyone starts together: this is the concurrency we ask for
    for _ in range(count):
        start = rng.randrange(0, max(1, total - WINDOW))
        end = min(total - 1, start + WINDOW - 1)
        began = time.perf_counter()
        try:
            status, headers, body = call(
                "GET", stream_url, headers={"Range": f"bytes={start}-{end}"}, timeout=30.0
            )
            elapsed = time.perf_counter() - began
            ok = status in (200, 206)
            results.append((elapsed, len(body), 0 if ok else status, None))
        except urllib.error.HTTPError as exc:
            results.append((time.perf_counter() - began, 0, exc.code, None))
        except Exception as exc:  # noqa: BLE001 - a failed request is a data point
            results.append((time.perf_counter() - began, 0, 0, type(exc).__name__))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="http://127.0.0.1:7861", help="API base URL (sessions, charts, resolve)")
    parser.add_argument("--stream-base", default="", help="play from this origin instead of --base (the streamer)")
    parser.add_argument("--track", default=None, help="track id; default: first chart track")
    parser.add_argument("--concurrency", type=int, default=32)
    parser.add_argument("--requests", type=int, default=256, help="total requests across all workers")
    parser.add_argument("--warmup", type=int, default=None, help="warm-up requests (default: one per worker)")
    args = parser.parse_args()

    base = args.base.rstrip("/")
    track = pick_track(base, open_session(base), args.track)
    probe_url = resolve(base, open_session(base), track, args.stream_base)
    total = probe_size(probe_url)

    workers = max(1, args.concurrency)
    per_worker = max(1, args.requests // workers)
    warmup = args.warmup if args.warmup is not None else workers

    print(f"api         : {base}")
    print(f"playing from: {args.stream_base or base}")
    print(f"track       : {track} ({total} bytes)")
    print(f"workers     : {workers} × {per_worker} requests (+{warmup} warm-up)")

    # Warm-up: first requests are cache misses (a fill) or a cold origin.
    for i in range(warmup):
        try:
            url = resolve(base, open_session(base), track, args.stream_base)
            call("GET", url, headers={"Range": f"bytes={i * WINDOW % total}-"}, timeout=60.0)
        except Exception:  # noqa: BLE001
            pass

    results: list = []
    barrier = threading.Barrier(workers)
    threads = [
        threading.Thread(
            target=worker, args=(base, args.stream_base, track, total, per_worker, 1000 + i, results, barrier)
        )
        for i in range(workers)
    ]
    began = time.perf_counter()
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    elapsed = time.perf_counter() - began

    latencies = sorted(r[0] for r in results)
    errors = [r for r in results if r[2] or r[3]]
    sent = sum(r[1] for r in results)
    total_requests = len(results)

    def pct(p: float) -> float:
        if not latencies:
            return 0.0
        return latencies[min(len(latencies) - 1, int(p * len(latencies)))]

    print(f"requests    : {total_requests} in {elapsed:.2f}s = {total_requests / max(elapsed, 1e-9):.1f} req/s")
    print(f"throughput  : {sent / max(elapsed, 1e-9) / 1e6:.2f} MB/s")
    print(
        "latency ms  : "
        f"p50={pct(0.50) * 1000:.1f} p95={pct(0.95) * 1000:.1f} p99={pct(0.99) * 1000:.1f} "
        f"max={(latencies[-1] * 1000 if latencies else 0):.1f} "
        f"mean={(statistics.fmean(latencies) * 1000 if latencies else 0):.1f}"
    )
    if errors:
        codes: dict[str, int] = {}
        for _elapsed, _size, status, exc in errors:
            key = exc or str(status)
            codes[key] = codes.get(key, 0) + 1
        print(f"errors       : {len(errors)}/{total_requests} → {codes}")
        sys.exit(1)
    print("errors      : none")


if __name__ == "__main__":
    main()
