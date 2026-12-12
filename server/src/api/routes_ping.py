"""One cheap answer with nothing in it.

The browser polls this to show a connection's round trip and to notice that the API
stopped answering at all. It starts no transcode, reads no database row and never touches
an upstream, so polling it costs a socket and a few bytes. It is deliberately not cached:
a cached answer would report the latency of the cache, not of the network.

The operator's own database round trip already exists at ``/internal/durable``; this file
does not repeat it, because two probes of the same thing drift apart.
"""

from __future__ import annotations

import time

from fastapi import APIRouter, Response

from .deps import ServicesDep

router = APIRouter()

_NO_STORE = {"Cache-Control": "no-store"}


@router.get("/ping", response_model=dict)
async def ping(services: ServicesDep, response: Response) -> dict[str, object]:
    """``{ok, now}``: the smallest possible proof that the API is answering."""
    response.headers.update(_NO_STORE)
    return {"ok": not services.draining, "now": int(time.time())}


@router.head("/ping")
async def ping_head(response: Response) -> Response:
    """A body-less probe for a timer that only needs the round trip."""
    return Response(status_code=200, headers={**_NO_STORE, "Server-Timing": "app;dur=0"})
