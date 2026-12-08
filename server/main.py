"""Alternative entrypoint — same server as ``app.py``, for local/Docker runs.

The Space entrypoint is ``app.py`` (``app_file`` in README.md, Gradio SDK);
everything real lives there. This file only makes the launch explicit so the
port, host and proxy headers are fixed in one readable place instead of
inheriting whatever the relauncher decides.

Why not ``gr.Blocks.launch()``: that would start a second HTTP server and let
Gradio pick its own port, which is how a Space ends up advertising 7860 while a
stale process still owns it. One server, one port, one owner.
"""

from __future__ import annotations

import logging
import os

import uvicorn

from app import app
from src.core.config import get_settings
from src.core.process_control import claim_port

log = logging.getLogger("auralis.main")

# The Space's `app_port`; overridable for a forwarded local session. Hosted, this
# waits for a draining predecessor and exits if the port never frees — see
# ``claim_port``.
PORT = claim_port(int(os.environ.get("PORT", get_settings().port)))


def main() -> None:
    if PORT != int(os.environ.get("PORT", get_settings().port)):
        log.warning("requested port was busy; serving on %s instead", PORT)
    # ZeroGPU startup report (no-op off ZeroGPU) — see src/core/zero_gpu.py.
    from src.core.zero_gpu import report_zero_gpu_startup

    report_zero_gpu_startup()
    os.environ["PORT"] = str(PORT)  # the status probes call this port back
    workers = max(1, int(os.environ.get("UVICORN_WORKERS", os.environ.get("WEB_CONCURRENCY", "1"))))
    loop = "auto"
    try:
        import uvloop  # noqa: F401

        loop = "uvloop"
    except Exception:
        pass
    target = "app:app" if workers > 1 else app
    uvicorn.run(
        target,
        host="0.0.0.0",
        port=PORT,
        workers=workers,
        loop=loop,
        log_level=os.environ.get("LOG_LEVEL", "info").lower(),
        proxy_headers=True,
        forwarded_allow_ips="*",
        timeout_keep_alive=30,
        timeout_graceful_shutdown=20,  # a live stream must not hold the port open
        access_log=False,  # request logging is handled by RequestContextMiddleware
    )


if __name__ == "__main__":
    main()
