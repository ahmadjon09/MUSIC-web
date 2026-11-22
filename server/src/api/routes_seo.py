"""Public share metadata and branded preview images. No account data is exposed."""
from __future__ import annotations

import asyncio
import io
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Query, Response

from ..core.errors import NotFound
from ..services.catalog.ids import validate_track_id
from .deps import ServicesDep, _need

router = APIRouter()


async def metadata(services, kind: str, item_id: str) -> dict:
    catalog = _need(services.catalog, "catalogue")
    if kind == "track":
        track = await catalog.get_track(validate_track_id(item_id))
        return {"title": track["title"], "artist": track["artist"]["username"], "cover_id": item_id, "duration_ms": track.get("duration_ms", 0)}
    if kind == "playlist" and item_id.isdigit() and len(item_id) <= 20:
        playlist = await catalog.get_playlist(item_id)
        tracks = playlist.get("tracks") or []
        return {"title": playlist["title"], "artist": playlist["artist"]["username"], "cover_id": str(tracks[0]["id"]) if tracks else None}
    raise NotFound("Page not found.")


@router.get("/seo/{kind}/{item_id}")
async def share_metadata(services: ServicesDep, kind: str, item_id: str, response: Response) -> dict:
    result = await metadata(services, kind, item_id)
    response.headers["Cache-Control"] = "public, max-age=300"
    return result


@router.get("/seo/sitemap")
async def sitemap_entries(services: ServicesDep) -> dict:
    db = _need(services.db, "database")
    rows = await db.read(lambda c: c.execute("SELECT id,last_seen FROM tracks ORDER BY last_seen DESC LIMIT 1000").fetchall())
    return {"items": [{"path": "/track/" + row["id"], "updated_at": row["last_seen"]} for row in rows]}


def render_card(title: str, artist: str, cover: bytes | None) -> bytes:
    from PIL import Image, ImageDraw, ImageFont, ImageOps
    try:
        with Image.open(Path(__file__).resolve().parents[2] / 'assets' / 'og-background.jpg') as background:
            image = ImageOps.fit(background.convert('RGB'), (1200, 630))
    except OSError:
        image = Image.new("RGB", (1200, 630), "#101317")
    draw = ImageDraw.Draw(image)
    def font(size):
        try:
            return ImageFont.truetype("DejaVuSans.ttf", size)
        except OSError:
            return ImageFont.load_default(size=size)
    if cover:
        try:
            with Image.open(io.BytesIO(cover)) as opened:
                if opened.width * opened.height <= 20_000_000:
                    image.paste(ImageOps.fit(opened.convert("RGB"), (400, 400)), (55, 55))
        except Exception:
            pass
    def lines(text, y, size, limit):
        words = text.split()
        line = ""
        count = 0
        for word in words:
            test = (line + " " + word).strip()
            if draw.textlength(test, font=font(size)) > 620 and line:
                draw.text((505, y), line, font=font(size), fill="#f5f0e8")
                y += size + 14
                count += 1
                line = word
                if count >= limit - 1:
                    break
            else:
                line = test
        while draw.textlength(line, font=font(size)) > 620:
            line = line[:-2]
        draw.text((505, y), line, font=font(size), fill="#f5f0e8")
    lines(title[:180], 115, 48, 3)
    lines(artist[:120], 355, 28, 1)
    draw.line((55, 515, 1145, 515), fill="#34332e", width=1)
    draw.text((55, 550), "AURALIS", font=font(30), fill="#e9ba70")
    draw.text((800, 552), "MUSIC, EVERYWHERE", font=font(20), fill="#b2b2aa")
    output = io.BytesIO()
    image.save(output, "PNG", optimize=True)
    return output.getvalue()


@router.get("/og.png")
async def og_image(services: ServicesDep, kind: Annotated[str, Query(pattern="^(track|playlist|site)$")] = "site", id: Annotated[str, Query(max_length=64)] = "") -> Response:
    result = {"title": "Music, everywhere", "artist": "Auralis", "cover_id": None} if kind == "site" else await metadata(services, kind, id)
    cover = None
    if result.get("cover_id") and services.artwork:
        try:
            art = await asyncio.wait_for(services.artwork.track_art(result["cover_id"], "lg"), 3)
            if art.content_type != "image/svg+xml":
                cover = art.body
        except Exception:
            pass
    body = await asyncio.to_thread(render_card, result["title"], result["artist"], cover)
    return Response(body, media_type="image/png", headers={"Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff"})
