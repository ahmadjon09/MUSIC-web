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
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

    cover_img: Image.Image | None = None
    if cover:
        try:
            with Image.open(io.BytesIO(cover)) as opened:
                if opened.width * opened.height <= 20_000_000:
                    cover_img = opened.convert("RGB")
        except Exception:
            cover_img = None

    if cover_img is not None:
        # Ambient cover-tinted backdrop with rich dark glass overlay for readability.
        backdrop = ImageOps.fit(cover_img, (1200, 630)).filter(ImageFilter.GaussianBlur(radius=42))
        backdrop = ImageEnhance.Brightness(backdrop).enhance(0.28)
        backdrop = ImageEnhance.Color(backdrop).enhance(1.25)
        overlay = Image.new("RGBA", (1200, 630), (14, 13, 11, 165))
        image = Image.alpha_composite(backdrop.convert("RGBA"), overlay).convert("RGB")
    else:
        try:
            with Image.open(Path(__file__).resolve().parents[2] / "assets" / "og-background.jpg") as background:
                image = ImageOps.fit(background.convert("RGB"), (1200, 630))
        except OSError:
            image = Image.new("RGB", (1200, 630), "#12110f")

    # Subtle saffron radial glow behind cover & header
    glow = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow)
    glow_draw.ellipse((20, 40, 520, 540), fill=(232, 163, 61, 34))
    glow_draw.ellipse((780, -80, 1320, 460), fill=(232, 163, 61, 22))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=55))
    image = Image.alpha_composite(image.convert("RGBA"), glow).convert("RGB")
    draw = ImageDraw.Draw(image, "RGBA")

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

    cover_box = (60, 72)
    cover_size = 408
    # Soft drop shadow behind the cover art
    shadow = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (cover_box[0] + 6, cover_box[1] + 14, cover_box[0] + cover_size + 6, cover_box[1] + cover_size + 14),
        radius=28,
        fill=(0, 0, 0, 165),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=18))
    image = Image.alpha_composite(image.convert("RGBA"), shadow).convert("RGB")
    draw = ImageDraw.Draw(image, "RGBA")

    if cover_img is not None:
        fitted = ImageOps.fit(cover_img, (cover_size, cover_size))
        mask = Image.new("L", (cover_size, cover_size), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, cover_size - 1, cover_size - 1), radius=26, fill=255)
        image.paste(fitted, cover_box, mask)
    else:
        draw.rounded_rectangle(
            (cover_box[0], cover_box[1], cover_box[0] + cover_size, cover_box[1] + cover_size),
            radius=26,
            fill=(30, 28, 24, 240),
        )
        # Waveform emblem on placeholder cover
        bars = [(0, 44), (30, 88), (60, 128), (90, 84), (120, 44)]
        cx = cover_box[0] + cover_size // 2 - 60
        cy = cover_box[1] + cover_size // 2
        for bx, bh in bars:
            draw.rounded_rectangle(
                (cx + bx - 6, cy - bh // 2, cx + bx + 6, cy + bh // 2),
                radius=6,
                fill=(232, 163, 61, 220),
            )

    draw.rounded_rectangle(
        (cover_box[0], cover_box[1], cover_box[0] + cover_size, cover_box[1] + cover_size),
        radius=26,
        outline=(255, 244, 224, 52),
        width=2,
    )

    text_x = 516
    max_w = 624

    if badge:
        badge_font = font(18, bold=True)
        badge_text = badge[:60].upper()
        bw = min(max_w, int(draw.textlength(badge_text, font=badge_font)) + 28)
        draw.rounded_rectangle((text_x, 76, text_x + bw, 114), radius=19, fill=(232, 163, 61, 42), outline=(232, 163, 61, 140), width=1)
        draw.text((text_x + 14, 84), badge_text, font=badge_font, fill="#f2ba63")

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

    title_y = 138 if badge else 110
    after_title_y = draw_wrapped(title[:180], title_y, 46, 3, "#faf5ec", bold=True)
    artist_y = max(after_title_y + 14, 342)
    draw_wrapped(artist[:120], artist_y, 30, 1, "#ded7c9")
    if subtitle:
        draw_wrapped(subtitle[:120], artist_y + 48, 21, 1, "#afa89a")

    draw.line((60, 524, 1140, 524), fill=(255, 244, 224, 32), width=1)

    # Brand waveform badge at bottom-left
    draw.rounded_rectangle((60, 546, 102, 588), radius=10, fill="#e8a33d")
    for idx_b, bh in enumerate((12, 20, 26, 18, 12)):
        bx = 69 + idx_b * 6
        by = 567 - bh // 2
        draw.rounded_rectangle((bx, by, bx + 3, by + bh), radius=1, fill="#1a1408")

    draw.text((116, 551), "AURALIS", font=font(28, bold=True), fill="#f5f0e6")
    draw.text((760, 557), "AURALIS.VEBOX.UZ  ·  LISTEN NOW", font=font(18, bold=True), fill="#b9b2a4")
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
