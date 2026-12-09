"""Auralis streamer — FastAPI routes with a Gradio status page mounted at "/".

The Space runs ``python app.py`` (``app_file: app.py`` in README.md, Gradio
SDK). One uvicorn process on port 7860 serves the audio routes and the page:
``/healthz`` and ``/stream/{track_id}`` are registered before the Gradio mount
so the mount never shadows them.
"""

from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from typing import AsyncIterator

import gradio as gr
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import PlainTextResponse, Response

from config import Settings
from streaming import Streamer, trim_loop

log = logging.getLogger("streamer.app")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    streamer: Streamer = app.state.streamer
    trimmer = asyncio.create_task(trim_loop(streamer))
    try:
        yield
    finally:
        trimmer.cancel()
        for task in list(streamer.fill_tasks):
            task.cancel()
        await asyncio.gather(trimmer, *streamer.fill_tasks, return_exceptions=True)
        await streamer.client.aclose()


def build_status_page(streamer: Streamer) -> gr.Blocks:
    """The home page: what the cache holds, read from the live process."""
    with gr.Blocks(title="Auralis Streamer") as page:
        gr.Markdown("## Auralis Streamer\nSigned links, byte cache, Range serving.")
        status = gr.JSON(label="health")
        refresh = gr.Button("Refresh")
        page.load(streamer.health, outputs=status)
        refresh.click(streamer.health, outputs=status)
    return page


def create_app(settings: Settings, streamer: Streamer | None = None) -> FastAPI:
    streamer = streamer or Streamer(settings)
    app = FastAPI(
        title="Auralis Streamer",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    app.state.streamer = streamer

    @app.get("/healthz")
    async def healthz() -> dict:
        return streamer.health()

    @app.get("/stream/{track_id}")
    async def stream(
        request: Request,
        track_id: str,
        s: str | None = None,
        exp: str | None = None,
        sig: str | None = None,
    ) -> Response:
        return await streamer.serve(track_id, s, exp, sig, request.headers.get("range"))

    try:
        gr.mount_gradio_app(
            app,
            build_status_page(streamer),
            path="/",
            show_error=False,
            footer_links=[],
            theme=gr.themes.Base(),
            ssr_mode=False,
            server_port=settings.port,
        )
        log.info("status page mounted at /")
    except Exception as exc:  # noqa: BLE001 - the audio routes must not die with it
        log.warning("gradio mount failed; serving a plain root: %s", exc)

        @app.get("/", include_in_schema=False)
        async def fallback_status() -> PlainTextResponse:
            return PlainTextResponse("Auralis streamer — see /healthz")

    return app


def main() -> None:
    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        format="%(levelname)s %(name)s %(message)s",
    )
    settings = Settings.from_env()
    app = create_app(settings)
    log.info("streamer listening on 0.0.0.0:%d", settings.port)
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=settings.port,
        log_level="info",
        proxy_headers=True,
        forwarded_allow_ips="*",
        # A stream that outlives SIGTERM must not hold the port open forever.
        timeout_graceful_shutdown=20,
    )


if __name__ == "__main__":
    main()
