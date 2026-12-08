"""Keep the Space inside one port, and the process idle when nobody is using it.

Two Hugging Face-specific problems are solved here.

1. **Port collision.** Gradio's ``mount_gradio_app`` bakes ``server_port=7860``
   into ``blocks.config`` and its queued-event routes POST back to
   ``{scheme}://{server_name}:{server_port}/gradio_api/...``. If the container
   happens to run on any other port (a locally forwarded session, a proxy that
   remaps 7860, a second process that rebound it) the browser is told to call a
   port that is either dead or — worse — owned by a stale, half-dead server from
   a previous run. That is the "zombie port": the page loads, the status dot
   never turns green, and requests vanish into a process nobody is watching.
   ``bind_expected_port`` refuses to start unless the process really holds the
   port Gradio will advertise, and ``normalize_advertised_port`` rewrites the
   config to whatever the process actually bound.

2. **Idle CPU.** Gradio's queue runners poll in a tight loop while nothing is
   queued: ``Queue.start_processing`` sleeps 1 ms between polls and
   ``Queue.start_progress_updates`` sleeps 10 ms. On the free CPU tier that is a
   permanent ~5 % of the core — the Space burns its quota rendering nothing.
   The status page has no queued events at all, so the queue is redundant; it is
   stopped once the app is up, which takes idle CPU to ~0 %. It is restarted
   automatically for the rare case a queued event ever arrives.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import socket
import time
from typing import Any

log = logging.getLogger("auralis.ports")

GRADIO_DEFAULT_PORT = 7860


# --------------------------------------------------------------------------- port
def _port_in_use(port: int) -> bool:
    """True when a TCP listener already answers on ``port`` (any address)."""
    for host in ("127.0.0.1", "::1"):
        family = socket.AF_INET6 if ":" in host else socket.AF_INET
        with contextlib.suppress(OSError):
            probe = socket.socket(family, socket.SOCK_STREAM)
            probe.settimeout(0.25)
            try:
                probe.connect((host, port))
                return True
            finally:
                probe.close()
    return False


def pick_port(preferred: int) -> int:
    """Return ``preferred`` when free, otherwise the next free port above it.

    Hugging Face routes to the port named in the Space config, so on the Space
    this always returns ``preferred``; locally it keeps a second `uvicorn`
    invocation (or a leftover from a previous run) from silently taking over the
    port that the first process is still advertising.
    """
    if not _port_in_use(preferred):
        return preferred
    for candidate in range(preferred + 1, preferred + 21):
        if not _port_in_use(candidate):
            log.warning(
                "port %s is already in use; taking %s instead", preferred, candidate,
                extra={"extra_fields": {"preferred": preferred, "chosen": candidate}},
            )
            return candidate
    raise RuntimeError(f"ports {preferred}-{preferred + 20} are all in use")


def wait_for_port(port: int, timeout: float = 10.0) -> bool:
    """True when ``port`` stops being busy within ``timeout`` seconds.

    A predecessor that received SIGTERM may still be draining (closing streams,
    waiting out its graceful-shutdown budget) when the replacement starts.
    """
    deadline = time.monotonic() + timeout
    while _port_in_use(port):
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.5)
    return True


def claim_port(preferred: int, *, hosted: bool | None = None, wait: float = 10.0) -> int:
    """The port this process must own.

    Locally a busy port is a leftover from an earlier run: move up one, as
    ``pick_port`` always has. On a hosted deployment the platform routes to one
    fixed port, so quietly serving on another would leave a stale process
    answering the health checks forever — wait for the predecessor to finish
    draining, and if it never does, exit loudly so a clean container replaces
    this one.
    """
    if hosted is None:
        hosted = bool(os.environ.get("SPACE_ID") or os.environ.get("HF_SPACE"))
    if not hosted:
        return pick_port(preferred)
    if wait_for_port(preferred, timeout=wait):
        return preferred
    log.error(
        "port %s is still held by a previous process; exiting so a clean one can take it",
        preferred,
        extra={"extra_fields": {"port": preferred}},
    )
    raise SystemExit(1)


def verify_bound(port: int) -> bool:
    """True when this machine is listening on ``port`` (checked via /proc).

    Called after the server is up, so the log states plainly whether the port
    Gradio advertises is the port that is really serving. Failure is not fatal —
    a proxy may accept on our behalf — but it must never be silent.
    """
    import pathlib

    for table, width in (("/proc/net/tcp", 8), ("/proc/net/tcp6", 32)):
        try:
            lines = pathlib.Path(table).read_text().splitlines()[1:]
        except OSError:
            continue
        for line in lines:
            fields = line.split()
            if len(fields) < 4 or fields[3] != "0A":  # 0A == LISTEN
                continue
            local = fields[1].rsplit(":", 1)[-1]
            try:
                if int(local, 16) == port:
                    return True
            except ValueError:
                continue
    return False


def normalize_advertised_port(blocks: Any, actual_port: int) -> None:
    """Point Gradio's config at the port we actually bound.

    ``mount_gradio_app`` stores ``server_port`` on the Blocks object and builds
    ``config.root`` / every queued-event call URL from it. Both are corrected so a
    remapped deployment cannot hand the browser a dead port.
    """
    blocks.server_port = actual_port
    config = getattr(blocks, "config", None)
    if config is None:
        return

    # Gradio 6 exposes the config as a plain dict.
    def _rewrite(container: Any) -> None:
        root = container.get("root") if isinstance(container, dict) else getattr(container, "root", None)
        if root is None or f":{GRADIO_DEFAULT_PORT}" in str(root):
            new_root = str(root or "").replace(f":{GRADIO_DEFAULT_PORT}", f":{actual_port}")
            if isinstance(container, dict):
                container["root"] = new_root
            else:
                container.root = new_root

    _rewrite(config)


# ---------------------------------------------------------------------------- cpu
async def quiesce_queue(blocks: Any, *, initial_delay: float = 2.0) -> None:
    """Stop Gradio's idle polling loops; watchdog stays as the safety net.

    Stopping is only safe while no event is queued, so the queue is re-checked
    every second. ``Queue.stopped`` is flipped back to ``False`` before the
    queue is inspected again — a queued event arriving during a stopped window
    would otherwise sit unprocessed forever.
    """
    await asyncio.sleep(initial_delay)
    queue = getattr(blocks, "_queue", None)
    if queue is None:  # pragma: no cover - only if Gradio changes internals
        log.warning("gradio queue internals missing; idle polling left running")
        return

    stopped = False
    while True:
        try:
            pending = len(queue)
        except Exception:  # noqa: BLE001 - never let the watchdog die
            pending = 0
        if pending > 0 and stopped:
            queue.stopped = False
            queue.start()
            stopped = False
            log.info("gradio queue resumed (event arrived)")
        elif pending == 0 and not stopped:
            queue.stopped = True
            stopped = True
            log.info("gradio queue quiesced (idle cpu ~0%%)")
        await asyncio.sleep(1.0)
