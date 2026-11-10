"""Auralis API — FastAPI application with the Gradio status page mounted at "/".

This file is the Space entrypoint (``app_file: app.py`` in README.md, Gradio
SDK). The Space runs ``python app.py``; the ``__main__`` block at the bottom
starts the single uvicorn server on port 7860, which serves both the API
(/api/v1) and the mounted Gradio status page (/).

Run locally:   python app.py          (or: python main.py — identical server)

Notes
-----
* The live OpenAPI docs (/docs, /redoc, /openapi.json) are disabled on purpose.
  The contract is published in docs/API.md instead.
* Gradio's own API surface is disabled (``show_api=False``); only the status page
  is reachable from "/".
* The Gradio shell is mounted client-side only (``ssr_mode=False``) and its idle
  polling loops are parked once the app is serving — see
  ``src/core/process_control.py`` for why that matters on the free CPU tier.
"""

from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import ORJSONResponse, PlainTextResponse

from src.api import routes_catalog, routes_media, routes_system
from src.core.config import get_settings
from src.core.cors import CorsMiddleware
from src.core.errors import register_error_handlers
from src.core.health import probe_upstream
from src.core.logging import configure_logging
from src.core.middleware import RequestContextMiddleware
from src.core.security import OriginPolicy
from src.core.process_control import (
    normalize_advertised_port,
    pick_port,
    quiesce_queue,
    verify_bound,
)
from src.services.maintenance import YtDlpKeeper

settings = get_settings()
configure_logging(json_output=settings.log_json)
log = logging.getLogger("auralis.app")

ROBOTS = "User-agent: *\nDisallow: /\n"


def _is_loopback_pattern(entry: str) -> bool:
    """True for an allow-list entry that only ever names this machine."""
    host = entry.partition("://")[2].split(":")[0]
    return host in {"localhost", "127.0.0.1", "[::1]", "0.0.0.0"}


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    from src.api.deps import Services

    services = Services.create(get_settings())
    application.state.services = services

    keeper = YtDlpKeeper(services.settings)
    application.state.keeper = keeper
    keeper.start()

    # Warm the SoundCloud client_id in the background: the first yt-dlp bootstrap
    # costs ~2 s and should not land on a user's first search.
    async def _warm() -> None:
        try:
            await services.soundcloud.client_id()
            await services.soundcloud.chart_trending(limit=10)
            log.info("upstream warmed")
        except Exception as exc:  # noqa: BLE001 - warm-up is best effort
            log.info("upstream warm-up skipped", extra={"extra_fields": {"err": str(exc)[:120]}})

    application.state.warm_task = asyncio.create_task(_warm())

    # Gradio's queue polls every 1 ms even with nothing queued (~5 % of a core).
    # This shell has no queued events, so the loops are parked once the mount has
    # finished starting them. Scheduling here (rather than in an on_event hook) is
    # required: mount_gradio_app wraps this lifespan, and Starlette only runs
    # on_event handlers from its own default lifespan.
    async def _park_gradio() -> None:
        await asyncio.sleep(2.5)
        if not verify_bound(services.settings.port):
            log.error(
                "gradio advertises port %s but nothing is listening on it — "
                "client-side calls will fail. Start with PORT=%s and --port %s",
                services.settings.port, services.settings.port, services.settings.port,
            )
        blocks = getattr(application.state, "gradio_blocks", None) or _GRADIO_BLOCKS
        if blocks is not None:
            await quiesce_queue(blocks, initial_delay=0.0)

    application.state.parking_task = asyncio.create_task(_park_gradio())

    # One observation a minute feeds the public status page. Without it the page
    # could only ever say "the process is up", which is the least useful thing a
    # status page can say.
    async def _sample_health() -> None:
        while True:
            services.health.record(probe_upstream(services))
            await asyncio.sleep(60)

    application.state.health_task = asyncio.create_task(_sample_health())

    # Origin policy is the single most common cause of "sessions work, catalogue
    # 403s". Say out loud, at boot, what will be allowed and what will not.
    policy = OriginPolicy.from_settings(services.settings)
    log.info(
        "auralis ready",
        extra={"extra_fields": {
            "version": services.settings.version,
            "env": services.settings.environment,
            "session_required": services.settings.require_session,
            "turnstile": bool(services.settings.turnstile_secret),
            "origin_enforced": policy.active,
            "allowed_origins": list(policy.entries)[:8],
        }},
    )
    if policy.active and all(_is_loopback_pattern(entry) for entry in policy.entries):
        log.warning(
            "origin allow-list contains only localhost — a deployed browser client "
            "will get 403 forbidden_origin on every catalogue call. Set "
            "ALLOWED_ORIGINS=https://<your-client-host> (comma-separated) on the Space.",
            extra={"extra_fields": {"allowed_origins": list(policy.entries)}},
        )
    if services.settings.require_session and not services.settings.session_secret:
        log.error(
            "REQUIRE_SESSION is on but SESSION_SECRET is empty — sessions cannot be "
            "signed. Set SESSION_SECRET in the Space settings."
        )
    try:
        yield
    finally:
        application.state.health_task.cancel()
        await keeper.stop()
        await services.audio.shutdown()
        await services.soundcloud.close()
        await services.lyrics.close()


def create_app() -> FastAPI:
    app = FastAPI(
        title="Auralis API",
        version=settings.version,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        default_response_class=ORJSONResponse,
        lifespan=lifespan,
    )

    # CORS is outermost so preflights never reach auth: /stream is read by the
    # <audio> element, which sends Range without a session header.
    # CORS and the origin gate share one compiled policy (settings →
    # OriginPolicy), so they cannot disagree about who is allowed in.
    app.add_middleware(CorsMiddleware, settings=settings)
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.add_middleware(RequestContextMiddleware)
    register_error_handlers(app)

    app.include_router(routes_system.router, prefix="/api/v1", tags=["system"])
    app.include_router(routes_catalog.router, prefix="/api/v1", tags=["catalog"])
    app.include_router(routes_media.router, prefix="/api/v1", tags=["media"])

    @app.get("/robots.txt", include_in_schema=False)
    async def robots() -> PlainTextResponse:
        return PlainTextResponse(ROBOTS)

    @app.get("/healthz", include_in_schema=False)
    async def healthz_alias():  # convenience alias used by uptime monitors
        from fastapi.responses import RedirectResponse

        return RedirectResponse("/api/v1/healthz", status_code=307)

    return app


app = create_app()


def _mount_status_page() -> Any:
    """Mount Gradio at '/' after the API routes so it never shadows /api."""
    try:
        import gradio as gr

        from src.status_page import build_status_page

        blocks, css, _js = build_status_page()

        # Client-side rendering: no Node subprocess competing with the API for
        # the Space's single vCPU. The config advertises the port this process
        # really binds, so a remapped deployment cannot point the browser at a
        # dead (or stale) port.
        gr.mount_gradio_app(
            app,
            blocks,
            path="/",
            show_error=False,
            footer_links=[],
            theme=gr.themes.Base(),
            css=css,
            ssr_mode=False,
            server_port=settings.port,
        )
        normalize_advertised_port(blocks, settings.port)
        app.state.gradio_blocks = blocks
        log.info(
            "gradio status page mounted at /",
            extra={"extra_fields": {"port": settings.port, "ssr": False}},
        )
        return blocks
    except Exception as exc:  # noqa: BLE001
        log.warning(
            "gradio mount failed; serving fallback status",
            extra={"extra_fields": {"err": str(exc)[:200]}},
        )

        @app.get("/", include_in_schema=False)
        async def fallback_status() -> PlainTextResponse:
            return PlainTextResponse("Auralis API — in deployment. See /api/v1/healthz")

        return None


_GRADIO_BLOCKS = _mount_status_page()


if __name__ == "__main__":
    import uvicorn

    # Take the port the Space asked for; if something already holds it (a
    # leftover process from an earlier run), move up rather than contending, and
    # point Gradio's config at the port actually bound.
    port = pick_port(int(os.environ.get("PORT", settings.port)))
    if _GRADIO_BLOCKS is not None:
        normalize_advertised_port(_GRADIO_BLOCKS, port)
    # ZeroGPU: Blocks.launch() is never called in this process (uvicorn
    # serves the mounted app), so the spaces startup report must be sent
    # explicitly or ZeroGPU stops the Space. No-op off ZeroGPU.
    from src.core.zero_gpu import report_zero_gpu_startup

    report_zero_gpu_startup()
    uvicorn.run(
        "app:app",
        host="0.0.0.0",
        port=port,
        log_level="info",
        proxy_headers=True,
        forwarded_allow_ips="*",
    )
