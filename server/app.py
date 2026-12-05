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

import anyio
from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse, ORJSONResponse, PlainTextResponse, Response

from src.api import routes_account, routes_art, routes_catalog, routes_media, routes_system, routes_seo, routes_admin, routes_social, routes_dm
from src.core.config import get_settings
from src.core.cors import CorsMiddleware
from src.core.errors import register_error_handlers
from src.core.logging import configure_logging, safe_reason
from src.core.middleware import RequestContextMiddleware
from src.core.security import OriginPolicy
from src.core.tunnel import CloudflareTunnelKeeper
from src.core.process_control import (
    normalize_advertised_port,
    pick_port,
    quiesce_queue,
    verify_bound,
)
from src.services.maintenance import ExtractorKeeper
from src.services.probes import build_probes
from src.services.status_store import ProbeRunner

settings = get_settings()
configure_logging(json_output=settings.log_json)
log = logging.getLogger("auralis.app")

ROBOTS = (
    "User-agent: *\n"
    "Allow: /api/v1/og.png\n"
    "Allow: /api/v1/art/\n"
    "Allow: /api/v1/seo/\n"
    "Allow: /api/v1/share/\n"
    "Allow: /share/\n"
    "Allow: /s/\n"
    "Allow: /sitemap.xml\n"
    "Disallow: /api/v1/admin\n"
    "Disallow: /api/v1/auth\n"
    "Disallow: /api/v1/me\n"
    "Disallow: /api/v1/dm\n"
    "Disallow: /gradio_api/\n"
    f"Sitemap: {(os.environ.get('PUBLIC_SITE_URL') or 'https://auralis.vebox.uz').strip().rstrip('/')}/sitemap.xml\n"
)


def _is_loopback_pattern(entry: str) -> bool:
    """True for an allow-list entry that only ever names this machine."""
    host = entry.partition("://")[2].split(":")[0]
    return host in {"localhost", "127.0.0.1", "[::1]", "0.0.0.0"}


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    from src.api.deps import Services

    try:
        anyio.to_thread.current_default_thread_limiter().total_tokens = 128
    except Exception:  # noqa: BLE001
        pass

    services = Services.create(get_settings())
    application.state.services = services

    keeper = ExtractorKeeper(services.settings)
    application.state.keeper = keeper
    keeper.start()

    tunnel = CloudflareTunnelKeeper(
        services.settings.cloudflare_tunnel_token,
        protocol=services.settings.cloudflare_tunnel_protocol,
    )
    application.state.tunnel = tunnel
    if services.settings.environment != "test" and tunnel.enabled:
        tunnel.start()

    if services.status is not None:
        await services.status.bootstrap()

    from src.services.admin import AdminService, Sampler
    if services.settings.environment != "test" and services.settings.admin_auto_create and services.db is not None:
        try:
            auto_admin = await AdminService(services.db, services.accounts).ensure_initial_admin(
                email=services.settings.admin_auto_email or services.settings.admin_bootstrap_email,
                password=services.settings.admin_auto_password,
            )
            if auto_admin:
                if auto_admin.get("password"):
                    log.warning(
                        "INITIAL ADMIN ACCOUNT AUTO-GENERATED — email=%s password=%s (change password after first sign-in)",
                        auto_admin["email"],
                        auto_admin["password"],
                    )
                else:
                    log.warning(
                        "INITIAL ADMIN ACCESS AUTO-GRANTED to existing account email=%s",
                        auto_admin["email"],
                    )
        except Exception as exc:  # noqa: BLE001
            log.warning("auto-admin bootstrap skipped", extra={"extra_fields": {"why": safe_reason(exc)}})

    admin_task = asyncio.create_task(Sampler(services).run())

    feed_task = asyncio.create_task(services.feeds.run()) if services.feeds is not None else None

    # Warm the catalogue in the background: the first key bootstrap costs ~2 s and
    # the first chart and listing fetches should not land on a user's first search.
    async def _warm() -> None:
        try:
            # The status page and the account cache read from the local database the boot
            # restore has just filled, so read them again rather than trusting whatever an
            # earlier process cached. Cheap, and it means a rebuilt Space shows its real
            # history on the first request instead of an empty page.
            if services.status is not None:
                await services.status.public_snapshot()
            await services.discovery.client_id()
            await services.discovery.chart_trending(limit=10)
            if services.catalog is not None:
                await services.catalog.chart(limit=20)
            sources = services.catalog.source_header() if services.catalog is not None else "none"
            log.info("catalogue warmed", extra={"extra_fields": {"sources": sources}})
        except Exception as exc:  # noqa: BLE001 - warm-up is best effort
            log.warning("catalogue warm-up skipped", extra={"extra_fields": {"why": safe_reason(exc)}})

    application.state.warm_task = asyncio.create_task(_warm())

    # Uptime monitoring runs inside the process, so a restart leaves a hole in the
    # samples; ``StatusStore.book_gap`` decides how that hole is booked.
    if services.settings.status_enabled and services.status is not None:
        port = int(os.environ.get("PORT", services.settings.port))
        services.probes = ProbeRunner(services.status, build_probes(services, port))
        services.probes.start()

    async def _housekeeping() -> None:
        while True:
            await asyncio.sleep(3600)
            try:
                if services.accounts is not None:
                    await services.accounts.prune()
                if services.artwork is not None:
                    await asyncio.to_thread(services.artwork.prune)
                if services.dm is not None:
                    removed = await services.dm.cleanup_expired_media()
                    if removed:
                        log.info("dm media cleaned", extra={"extra_fields": {"removed": removed}})
            except Exception:  # noqa: BLE001
                log.exception("housekeeping failed")

    application.state.housekeeping_task = asyncio.create_task(_housekeeping())

    # Daily/periodic catalogue harvester: keeps Neon DB tracks & artists growing
    # automatically for sitemap.xml and keeps popular genre/chart caches warm.
    async def _sitemap_harvester() -> None:
        if services.settings.environment == "test" or services.catalog is None:
            return
        from src.services.catalog.genres import SLUGS

        slug_index = 0
        await asyncio.sleep(8)
        while True:
            try:
                await services.catalog.chart(limit=50)
                if SLUGS:
                    for _ in range(3):
                        slug = SLUGS[slug_index % len(SLUGS)]
                        slug_index += 1
                        await services.catalog.genre(slug, limit=30)
                        await asyncio.sleep(1.0)
                log.info("sitemap catalogue refreshed", extra={"extra_fields": {"genre_cursor": slug_index}})
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                log.warning("sitemap harvester pass skipped", extra={"extra_fields": {"why": safe_reason(exc)}})
            await asyncio.sleep(6 * 3600)

    application.state.harvester_task = asyncio.create_task(_sitemap_harvester())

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

    # Origin policy is the single most common cause of "sessions work, catalogue
    # 403s". Say out loud, at boot, what will be allowed and what will not.
    policy = OriginPolicy.from_settings(services.settings)
    log.info(
        "auralis ready",
        extra={"extra_fields": {
            "version": services.settings.version,
            "env": services.settings.environment,
            "db_backend": services.db.backend if services.db else "none",
            "imgbb": bool(services.imgbb and services.imgbb.enabled),
            "session_required": services.settings.require_session,
            "turnstile": bool(services.settings.turnstile_secret),
            "cloudflare_tunnel": tunnel.enabled,
            "origin_enforced": policy.active,
            "allowed_origins": list(policy.entries)[:8],
        }},
    )
    if services.imgbb is None or not services.imgbb.enabled:
        log.warning(
            "IMGBB_API_KEY is empty — profile photo, playlist cover and DM image uploads "
            "will be rejected in production. Set IMGBB_API_KEY in the Space secrets."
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
        admin_task.cancel()
        await asyncio.gather(admin_task, return_exceptions=True)
        if feed_task is not None:
            feed_task.cancel()
            await asyncio.gather(feed_task, return_exceptions=True)
        if services.feeds is not None:
            await services.feeds.stop()
        if services.imgbb is not None:
            await services.imgbb.close()
        application.state.housekeeping_task.cancel()
        application.state.harvester_task.cancel()
        await asyncio.gather(application.state.harvester_task, return_exceptions=True)
        if services.probes is not None:
            await services.probes.stop()
        await tunnel.stop()
        await keeper.stop()
        await services.audio.shutdown()
        await services.discovery.close()
        if services.primary is not None:
            await services.primary.close()
        if services.catalog is not None:
            await services.catalog.close()
        if services.catalog is not None and services.catalog.extended is not None:
            await services.catalog.extended.close()
        if services.catalog is not None and services.catalog.uz is not None:
            await services.catalog.uz.close()
        if services.artwork is not None:
            await services.artwork.close()
        await services.lyrics.close()
        if services.db is not None:
            services.db.close()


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

    app.include_router(routes_admin.router, prefix="/api/v1")
    app.include_router(routes_seo.router, prefix="/api/v1")
    app.include_router(routes_system.router, prefix="/api/v1", tags=["system"])
    app.include_router(routes_catalog.router, prefix="/api/v1", tags=["catalog"])
    app.include_router(routes_media.router, prefix="/api/v1", tags=["media"])
    app.include_router(routes_art.router, prefix="/api/v1", tags=["art"])
    app.include_router(routes_account.router, prefix="/api/v1", tags=["account"])
    app.include_router(routes_social.router, prefix="/api/v1", tags=["social"])
    app.include_router(routes_dm.router, prefix="/api/v1", tags=["dm"])

    @app.get("/robots.txt", include_in_schema=False)
    async def robots() -> PlainTextResponse:
        return PlainTextResponse(
            ROBOTS,
            headers={"Cache-Control": "public, max-age=3600", "CDN-Cache-Control": "public, max-age=86400"},
        )

    @app.get("/share/{kind}/{item_id}", include_in_schema=False)
    @app.get("/s/{kind}/{item_id}", include_in_schema=False)
    async def public_share_card(request: Request, kind: str, item_id: str) -> HTMLResponse:
        svc = getattr(app.state, "services", None)
        if svc is None:
            return HTMLResponse(status_code=503, content="Service warming up")
        return await routes_seo.render_share_html(svc, request, kind, item_id)

    @app.get("/sitemap.xml", include_in_schema=False)
    async def root_sitemap() -> Response:
        svc = getattr(app.state, "services", None)
        if svc is None:
            return Response(status_code=503)
        xml = await routes_seo.build_sitemap_xml(svc)
        return Response(
            xml,
            media_type="application/xml; charset=utf-8",
            headers={
                "Cache-Control": "public, max-age=1800, stale-while-revalidate=86400",
                "CDN-Cache-Control": "public, max-age=3600",
                "X-Content-Type-Options": "nosniff",
            },
        )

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
    os.environ["PORT"] = str(port)  # the status probes call this port back
    if _GRADIO_BLOCKS is not None:
        normalize_advertised_port(_GRADIO_BLOCKS, port)
    # ZeroGPU: Blocks.launch() is never called in this process (uvicorn
    # serves the mounted app), so the spaces startup report must be sent
    # explicitly or ZeroGPU stops the Space. No-op off ZeroGPU.
    from src.core.zero_gpu import report_zero_gpu_startup

    report_zero_gpu_startup()
    uvicorn_kwargs: dict[str, Any] = {
        "host": "0.0.0.0",
        "port": port,
        "log_level": "info",
        "proxy_headers": True,
        "forwarded_allow_ips": "*",
    }
    try:
        import uvloop  # noqa: F401
        uvicorn_kwargs["loop"] = "uvloop"
    except ImportError:
        pass
    try:
        import httptools  # noqa: F401
        uvicorn_kwargs["http"] = "httptools"
    except ImportError:
        pass
    uvicorn.run("app:app", **uvicorn_kwargs)
