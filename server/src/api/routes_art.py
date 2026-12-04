"""Cover art and artist images, always from our own address.

Public in the sense that an ``<img>`` tag can load them (no custom headers), but
still behind the origin gate, which accepts the page's ``Referer``. Responses are
immutable for real images and short-lived for generated placeholders, so the edge
can cache them hard and a later successful lookup still replaces a placeholder.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Response
from fastapi.responses import RedirectResponse

from ..core.errors import NotFound
from ..services.artwork import ArtResult, open_remote
from ..services.catalog.ids import is_primary_track, validate_artist_id, validate_track_id
from .deps import ServicesDep, _need, require_origin_header

router = APIRouter(dependencies=[Depends(require_origin_header)])

SizeParam = Annotated[str, Query(pattern="^(sm|md|lg)$")]


def _respond(result: ArtResult, if_none_match: str | None) -> Response:
    # A picture that lives on the image host is served from there: the browser
    # asks the host, not this server, and the host's own cache does the rest.
    if result.hosted:
        return RedirectResponse(
            result.hosted,
            status_code=302,
            headers={
                "Cache-Control": "public, max-age=31536000, immutable",
                "X-Content-Type-Options": "nosniff",
            },
        )
    headers = {
        "Cache-Control": result.cache_control,
        "ETag": result.etag,
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "cross-origin",
    }
    if result.content_type == "image/svg+xml":
        headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'"
    if if_none_match and result.etag in {part.strip() for part in if_none_match.split(",")}:
        return Response(status_code=304, headers=headers)
    return Response(content=result.body, media_type=result.content_type, headers=headers)


@router.get("/art/artist/{artist_id}")
async def artist_art(
    services: ServicesDep, artist_id: str, s: SizeParam = "md",
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    artwork = _need(services.artwork, "artwork")
    return _respond(await artwork.artist_art(validate_artist_id(artist_id), s), if_none_match)


@router.get("/art/u/{sig}/{payload}")
async def remote_art(
    services: ServicesDep, sig: str, payload: str, s: SizeParam = "md",
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """An image we issued the address for (playlist covers). Not an open proxy:
    the signature only verifies for addresses this server signed."""
    artwork = _need(services.artwork, "artwork")
    url = open_remote(sig, payload, services.settings.session_secret)
    if url is None:
        raise NotFound("Image not found.")
    return _respond(await artwork.remote_art(url, s), if_none_match)


@router.get("/art/{track_id}")
async def track_art(
    services: ServicesDep, track_id: str, s: SizeParam = "md",
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    artwork = _need(services.artwork, "artwork")
    track_id = validate_track_id(track_id)
    if not is_primary_track(track_id) and services.catalog is not None and services.directory is not None:
        # A numeric id we have not published yet (cold start, old link): load it so
        # its real cover is found instead of a placeholder.
        if await services.directory.track(track_id) is None:
            try:
                await services.catalog.get_track(track_id)
            except Exception:  # noqa: BLE001 - art never fails a page
                pass
    return _respond(await artwork.track_art(track_id, s), if_none_match)
