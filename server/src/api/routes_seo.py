"""Public share metadata, rich OpenGraph track cards, and dynamic XML sitemap."""
from __future__ import annotations

import asyncio
import datetime as dt
import html
import io
import os
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response

from ..core.cache import SwrCache
from ..core.errors import NotFound
from ..services.catalog.genres import GENRES
from ..services.catalog.ids import validate_artist_id, validate_track_id
from .deps import ServicesDep, _need

router = APIRouter()

_OG_CACHE = SwrCache(ttl=3600, stale=3600, max_items=500)
_DEFAULT_SITE = (os.environ.get("PUBLIC_SITE_URL") or "https://auralis.vebox.uz").strip().rstrip("/")
_STATIC_PATHS: tuple[tuple[str, str, str], ...] = (
    ("/", "daily", "1.0"),
    ("/charts", "hourly", "0.9"),
    ("/genres", "weekly", "0.8"),
    ("/search", "daily", "0.8"),
    ("/recognize", "weekly", "0.7"),
    ("/legal/privacy", "monthly", "0.3"),
    ("/legal/terms", "monthly", "0.3"),
    ("/legal/dmca", "monthly", "0.3"),
)


def _format_duration_ms(duration_ms: int) -> str:
    if duration_ms <= 0:
        return ""
    total_s = int(duration_ms // 1000)
    hours, rem = divmod(total_s, 3600)
    minutes, seconds = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{seconds:02d}"
    return f"{minutes}:{seconds:02d}"


def _format_count(value: int) -> str:
    if value <= 0:
        return ""
    if value >= 1_000_000:
        return f"{value / 1_000_000:.1f}M"
    if value >= 1_000:
        return f"{value / 1_000:.1f}K"
    return str(value)


async def metadata(services, kind: str, item_id: str) -> dict[str, Any]:
    catalog = _need(services.catalog, "catalogue")
    if kind == "track":
        track = await catalog.get_track(validate_track_id(item_id))
        return {
            "title": track["title"],
            "artist": (track.get("artist") or {}).get("username") or "Auralis",
            "cover_id": item_id,
            "duration_ms": int(track.get("duration_ms") or 0),
            "genre": track.get("genre") or "",
            "playback_count": int(track.get("playback_count") or 0),
        }
    if kind == "playlist" and item_id.isdigit() and len(item_id) <= 20:
        playlist = await catalog.get_playlist(item_id)
        tracks = playlist.get("tracks") or []
        return {
            "title": playlist["title"],
            "artist": (playlist.get("artist") or {}).get("username") or "Auralis",
            "cover_id": str(tracks[0]["id"]) if tracks else None,
            "track_count": len(tracks),
        }
    if kind == "artist":
        artist = await catalog.get_artist(validate_artist_id(item_id))
        return {
            "title": artist.get("username") or "Artist",
            "artist": "Auralis Artist",
            "artist_id": item_id,
            "track_count": int(artist.get("track_count") or 0),
        }
    raise NotFound("Page not found.")


@router.get("/seo/{kind}/{item_id}")
async def share_metadata(services: ServicesDep, kind: str, item_id: str, response: Response) -> dict[str, Any]:
    result = await metadata(services, kind, item_id)
    response.headers["Cache-Control"] = "public, max-age=300"
    return result


@router.get("/seo/sitemap")
async def sitemap_entries(services: ServicesDep, response: Response) -> dict[str, Any]:
    db = _need(services.db, "database")
    track_rows = await db.read(lambda c: c.execute("SELECT id,last_seen FROM tracks ORDER BY last_seen DESC LIMIT 5000").fetchall())
    artist_rows = await db.read(lambda c: c.execute("SELECT id,last_seen FROM artists ORDER BY last_seen DESC LIMIT 1000").fetchall())
    response.headers["Cache-Control"] = "public, max-age=1800"
    return {
        "items": [{"path": "/track/" + row["id"], "updated_at": row["last_seen"]} for row in track_rows],
        "artists": [{"path": "/artist/" + row["id"], "updated_at": row["last_seen"]} for row in artist_rows],
        "genres": [{"path": "/genre/" + g["slug"]} for g in GENRES],
    }


async def build_sitemap_xml(services: Any, site_url: str | None = None) -> str:
    base = (site_url or _DEFAULT_SITE).strip().rstrip("/")
    if not base.startswith(("http://", "https://")):
        base = _DEFAULT_SITE
    today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")

    def _iso_day(ts: Any) -> str:
        try:
            val = int(ts or 0)
            if val > 0:
                return dt.datetime.fromtimestamp(val, tz=dt.timezone.utc).strftime("%Y-%m-%d")
        except (TypeError, ValueError, OSError):
            pass
        return today

    entries: list[tuple[str, str, str, str]] = [
        (f"{base}{path}", today, freq, prio) for path, freq, prio in _STATIC_PATHS
    ]
    for g in GENRES:
        entries.append((f"{base}/genre/{g['slug']}", today, "daily", "0.8"))

    if services.db is not None:
        track_rows = await services.db.read(
            lambda c: c.execute("SELECT id, last_seen FROM tracks ORDER BY last_seen DESC LIMIT 10000").fetchall()
        )
        artist_rows = await services.db.read(
            lambda c: c.execute("SELECT id, last_seen FROM artists ORDER BY last_seen DESC LIMIT 2000").fetchall()
        )
        for row in track_rows:
            entries.append((f"{base}/track/{row['id']}", _iso_day(row["last_seen"]), "weekly", "0.7"))
        for row in artist_rows:
            entries.append((f"{base}/artist/{row['id']}", _iso_day(row["last_seen"]), "weekly", "0.6"))

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ]
    for loc, lastmod, freq, prio in entries:
        lines.append(
            f"  <url><loc>{html.escape(loc, quote=False)}</loc>"
            f"<lastmod>{lastmod}</lastmod>"
            f"<changefreq>{freq}</changefreq>"
            f"<priority>{prio}</priority></url>"
        )
    lines.append("</urlset>")
    return "\n".join(lines)


@router.get("/sitemap.xml")
async def sitemap_xml(services: ServicesDep) -> Response:
    xml = await build_sitemap_xml(services)
    return Response(
        xml,
        media_type="application/xml; charset=utf-8",
        headers={"Cache-Control": "public, max-age=1800", "X-Content-Type-Options": "nosniff"},
    )


def render_card(
    title: str,
    artist: str,
    cover: bytes | None,
    *,
    badge: str = "",
    subtitle: str = "",
) -> bytes:
    from PIL import Image, ImageDraw, ImageFont, ImageOps

    try:
        with Image.open(Path(__file__).resolve().parents[2] / "assets" / "og-background.jpg") as background:
            image = ImageOps.fit(background.convert("RGB"), (1200, 630))
    except OSError:
        image = Image.new("RGB", (1200, 630), "#101317")
    draw = ImageDraw.Draw(image)

    def font(size: int, *, bold: bool = False):
        candidates = (
            ("DejaVuSans-Bold.ttf", "DejaVuSans.ttf")
            if bold
            else ("DejaVuSans.ttf",)
        )
        for name in candidates:
            try:
                return ImageFont.truetype(name, size)
            except OSError:
                continue
        return ImageFont.load_default(size=size)

    cover_box = (55, 75)
    cover_size = 410
    if cover:
        try:
            with Image.open(io.BytesIO(cover)) as opened:
                if opened.width * opened.height <= 20_000_000:
                    fitted = ImageOps.fit(opened.convert("RGBA"), (cover_size, cover_size))
                    mask = Image.new("L", (cover_size, cover_size), 0)
                    ImageDraw.Draw(mask).rounded_rectangle((0, 0, cover_size - 1, cover_size - 1), radius=24, fill=255)
                    image.paste(fitted.convert("RGB"), cover_box, mask)
        except Exception:
            pass
    draw.rounded_rectangle(
        (cover_box[0], cover_box[1], cover_box[0] + cover_size, cover_box[1] + cover_size),
        radius=24,
        outline="#3d3a33",
        width=2,
    )

    text_x = 510
    max_w = 635

    if badge:
        draw.text((text_x, 86), badge[:64].upper(), font=font(20, bold=True), fill="#e9ba70")

    def draw_wrapped(text: str, start_y: int, size: int, max_lines: int, color: str, *, bold: bool = False) -> int:
        f = font(size, bold=bold)
        words = text.split()
        if not words:
            return start_y
        wrapped: list[str] = []
        current = ""
        idx = 0
        while idx < len(words):
            word = words[idx]
            candidate = (current + " " + word).strip()
            if draw.textlength(candidate, font=f) <= max_w or not current:
                current = candidate
                idx += 1
            else:
                wrapped.append(current)
                current = ""
                if len(wrapped) >= max_lines - 1:
                    break
        if len(wrapped) < max_lines:
            tail = " ".join([current, *words[idx:]]).strip() if idx < len(words) else current
            if tail:
                if idx < len(words) and not tail.endswith("…"):
                    tail = f"{tail}…"
                while len(tail) > 1 and draw.textlength(tail, font=f) > max_w:
                    tail = tail[:-2].rstrip() + "…"
                wrapped.append(tail)
        y = start_y
        for ln in wrapped[:max_lines]:
            draw.text((text_x, y), ln, font=f, fill=color)
            y += size + 14
        return y

    title_y = 132 if badge else 115
    after_title_y = draw_wrapped(title[:180], title_y, 46, 3, "#f5f0e8", bold=True)
    artist_y = max(after_title_y + 12, 345)
    draw_wrapped(artist[:120], artist_y, 30, 1, "#e8e0d4")
    if subtitle:
        draw_wrapped(subtitle[:120], artist_y + 46, 22, 1, "#a6a298")

    draw.line((55, 525, 1145, 525), fill="#34332e", width=1)
    draw.text((55, 552), "AURALIS", font=font(28, bold=True), fill="#e9ba70")
    draw.text((775, 556), "AURALIS.VEBOX.UZ  ·  MUSIC", font=font(20), fill="#b2b2aa")
    output = io.BytesIO()
    image.save(output, "PNG", optimize=True)
    return output.getvalue()


@router.get("/og.png")
async def og_image(
    services: ServicesDep,
    kind: Annotated[str, Query(pattern="^(track|playlist|artist|site)$")] = "site",
    id: Annotated[str, Query(max_length=64)] = "",
) -> Response:
    cache_key = f"{kind}:{id}"

    async def _build() -> bytes:
        if kind == "site":
            result: dict[str, Any] = {"title": "Music, everywhere", "artist": "Auralis", "cover_id": None}
            badge = "STREAMING PLAYER"
            subtitle = "Search, discover and listen across every device"
        else:
            result = await metadata(services, kind, id)
            parts: list[str] = [kind.upper()]
            if result.get("duration_ms"):
                parts.append(_format_duration_ms(int(result["duration_ms"])))
            if result.get("genre"):
                parts.append(str(result["genre"]))
            if kind == "playlist" and result.get("track_count"):
                parts.append(f"{result['track_count']} TRACKS")
            badge = " · ".join(p for p in parts if p)
            sub_parts: list[str] = []
            if result.get("playback_count"):
                sub_parts.append(f"{_format_count(int(result['playback_count']))} plays")
            if kind == "artist" and result.get("track_count"):
                sub_parts.append(f"{result['track_count']} tracks")
            subtitle = " · ".join(sub_parts)

        cover = None
        if result.get("cover_id") and services.artwork:
            try:
                art = await asyncio.wait_for(services.artwork.track_art(result["cover_id"], "lg"), 3)
                if art.content_type != "image/svg+xml":
                    cover = art.body
            except Exception:
                pass
        elif result.get("artist_id") and services.artwork:
            try:
                art = await asyncio.wait_for(services.artwork.artist_art(result["artist_id"], "lg"), 3)
                if art.content_type != "image/svg+xml":
                    cover = art.body
            except Exception:
                pass
        return await asyncio.to_thread(
            render_card,
            result["title"],
            result["artist"],
            cover,
            badge=badge,
            subtitle=subtitle,
        )

    body = await _OG_CACHE.through(cache_key, _build)
    return Response(body, media_type="image/png", headers={"Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff"})
