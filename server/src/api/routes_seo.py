"""Public share metadata, rich OpenGraph track cards, and auto-growing XML sitemap."""
from __future__ import annotations

import asyncio
import datetime as dt
import html
import io
import json
import os
import re
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote, urlparse

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse

from ..core.cache import SwrCache
from ..core.errors import NotFound
from ..services.catalog.genres import GENRES
from ..services.catalog.ids import validate_artist_id, validate_track_id
from .deps import ServicesDep, _need

router = APIRouter()

_OG_CACHE = SwrCache(ttl=3600, stale=3600, max_items=1000)
_DEFAULT_SITE = (os.environ.get("PUBLIC_SITE_URL") or "https://kyum.uz").strip().rstrip("/")
_ALLOWED_SITE_ORIGINS = frozenset({
    "https://kyum.uz",
    "https://www.kyum.uz",
    "https://auralis.vebox.uz",
    "https://kyum.vebox.uz",
})
_BOT_UA = re.compile(
    r"bot|crawl|spider|slurp|telegram|whatsapp|twitter|facebookexternalhit|"
    r"facebot|discord|slack|linkedin|pinterest|applebot|yandex|bingpreview|"
    r"vkshare|skypeuripreview|embedly|quora|outbrain|redditbot|curl|wget",
    re.IGNORECASE,
)

_STATIC_PATHS: tuple[tuple[str, str, str], ...] = (
    ("/", "daily", "1.0"),
    ("/charts", "hourly", "0.9"),
    ("/genres", "weekly", "0.8"),
    ("/search", "daily", "0.8"),
    ("/recognize", "weekly", "0.7"),
    ("/about", "monthly", "0.5"),
    ("/status", "daily", "0.4"),
    ("/privacy", "monthly", "0.3"),
    ("/terms", "monthly", "0.3"),
    ("/dmca", "monthly", "0.3"),
)

_PAGE_META: dict[str, tuple[str, str, str]] = {
    "charts": ("Top Charts", "Trending right now on KYUM", "LIVE CHARTS"),
    "genres": ("Browse Genres", "Pick a sound and keep going", "GENRES"),
    "search": ("Search Music", "Songs, artists and playlists", "SEARCH"),
    "recognize": ("Identify a Song", "Audio recognition on KYUM", "SONG RECOGNITION"),
    "about": ("About KYUM", "Fast, installable music player", "ABOUT KYUM"),
    "status": ("Service Status", "Live uptime and platform health", "STATUS"),
    "privacy": ("Privacy Policy", "Your library and privacy on KYUM", "LEGAL"),
    "terms": ("Terms of Service", "Listening terms on KYUM", "LEGAL"),
    "dmca": ("Copyright & DMCA", "Rights-holder reporting policy", "LEGAL"),
}


def resolve_site_origin(site_url: str | None = None, request: Request | None = None) -> str:
    candidates = [site_url]
    if request is not None:
        fwd_host = request.headers.get("x-forwarded-host", "").split(",")[0].strip().lower()
        if fwd_host:
            candidates.append(f"https://{fwd_host}")
        origin = request.headers.get("origin", "").strip()
        if origin:
            candidates.append(origin)
    for raw in candidates:
        if not raw:
            continue
        cleaned = raw.strip().rstrip("/")
        if cleaned in _ALLOWED_SITE_ORIGINS:
            return cleaned
    return _DEFAULT_SITE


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


_GENRE_MAP = {g["slug"]: g for g in GENRES}


async def metadata(services, kind: str, item_id: str) -> dict[str, Any]:
    if kind == "site":
        return {
            "title": "Music, everywhere",
            "artist": "KYUM",
            "cover_id": None,
        }
    if kind == "page":
        title, artist, badge = _PAGE_META.get(
            item_id.lower(),
            (item_id.replace("-", " ").title() or "KYUM", "KYUM Music Player", "KYUM"),
        )
        return {"title": title, "artist": artist, "badge": badge, "cover_id": None}
    if kind == "genre":
        info = _GENRE_MAP.get(item_id)
        label = info["name"] if info else item_id.replace("-", " ").title()
        blurb = info["blurb"] if info else "Curated genre stream on KYUM"
        cover_id = None
        if services.catalog is not None:
            try:
                items = await services.catalog.genre(item_id, limit=1)
                if items:
                    cover_id = str(items[0]["id"])
            except Exception:
                cover_id = None
        return {
            "title": f"{label} Music",
            "artist": blurb,
            "badge": f"GENRE · {label.upper()}",
            "cover_id": cover_id,
        }

    catalog = _need(services.catalog, "catalogue")
    if kind == "track":
        track = await catalog.get_track(validate_track_id(item_id))
        return {
            "title": track["title"],
            "artist": (track.get("artist") or {}).get("username") or "KYUM",
            "artist_ref_id": str((track.get("artist") or {}).get("id") or ""),
            "cover_id": item_id,
            "duration_ms": int(track.get("duration_ms") or 0),
            "genre": track.get("genre") or "",
            "playback_count": int(track.get("playback_count") or 0),
            "description": (track.get("description") or "")[:240],
        }
    if kind == "playlist" and item_id.isdigit() and len(item_id) <= 20:
        playlist = await catalog.get_playlist(item_id)
        tracks = playlist.get("tracks") or []
        return {
            "title": playlist["title"],
            "artist": (playlist.get("artist") or {}).get("username") or "KYUM",
            "cover_id": str(tracks[0]["id"]) if tracks else None,
            "track_count": len(tracks),
            "description": (playlist.get("description") or "")[:240],
        }
    if kind == "artist":
        artist = await catalog.get_artist(validate_artist_id(item_id))
        return {
            "title": artist.get("username") or "Artist",
            "artist": "Artist on KYUM",
            "artist_id": item_id,
            "track_count": int(artist.get("track_count") or 0),
            "description": (artist.get("bio") or "")[:240],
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
    track_rows = await db.read(
        lambda c: c.execute("SELECT id,title,artist,last_seen FROM tracks ORDER BY last_seen DESC LIMIT 10000").fetchall()
    )
    artist_rows = await db.read(
        lambda c: c.execute("SELECT id,name,last_seen FROM artists ORDER BY last_seen DESC LIMIT 3000").fetchall()
    )
    response.headers["Cache-Control"] = "public, max-age=600"
    return {
        "items": [
            {"path": "/track/" + row["id"], "title": row["title"], "artist": row["artist"], "updated_at": row["last_seen"]}
            for row in track_rows
        ],
        "artists": [
            {"path": "/artist/" + row["id"], "name": row["name"], "updated_at": row["last_seen"]}
            for row in artist_rows
        ],
        "genres": [{"path": "/genre/" + g["slug"], "name": g["name"]} for g in GENRES],
    }


async def build_sitemap_xml(services: Any, site_url: str | None = None, page: int | None = None) -> str:
    base = resolve_site_origin(site_url)
    today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")

    def _iso_day(ts: Any) -> str:
        try:
            val = int(ts or 0)
            if val > 0:
                return dt.datetime.fromtimestamp(val, tz=dt.timezone.utc).strftime("%Y-%m-%d")
        except (TypeError, ValueError, OSError):
            pass
        return today

    entries: list[tuple[str, str, str, str, str, str]] = []
    if page is None or page <= 1:
        for path, freq, prio in _STATIC_PATHS:
            entries.append((f"{base}{path}", today, freq, prio, "", ""))
        for g in GENRES:
            entries.append((
                f"{base}/genre/{g['slug']}",
                today,
                "daily",
                "0.8",
                f"{base}/og/genre/{quote(g['slug'], safe='')}.png",
                f"{g['name']} Music · KYUM",
            ))

    if services.db is not None:
        page_size = 20000
        offset = max(0, (page - 1) * page_size) if page and page > 1 else 0
        limit = page_size if page else 40000
        track_rows = await services.db.read(
            lambda c: c.execute(
                "SELECT id, title, artist, last_seen FROM tracks ORDER BY last_seen DESC LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
        )
        artist_rows = (
            await services.db.read(
                lambda c: c.execute(
                    "SELECT id, name, last_seen FROM artists ORDER BY last_seen DESC LIMIT 5000"
                ).fetchall()
            )
            if (page is None or page <= 1)
            else []
        )
        for row in track_rows:
            tid = str(row["id"])
            title = str(row["title"] or "").strip()
            artist = str(row["artist"] or "").strip()
            img_title = f"{title} — {artist} · KYUM" if title and artist else (title or "KYUM Track")
            entries.append((
                f"{base}/track/{quote(tid, safe='')}",
                _iso_day(row["last_seen"]),
                "weekly",
                "0.7",
                f"{base}/og/track/{quote(tid, safe='')}.png",
                img_title,
            ))
        for row in artist_rows:
            aid = str(row["id"])
            name = str(row["name"] or "").strip()
            entries.append((
                f"{base}/artist/{quote(aid, safe='')}",
                _iso_day(row["last_seen"]),
                "weekly",
                "0.6",
                f"{base}/og/artist/{quote(aid, safe='')}.png",
                f"{name} · KYUM" if name else "KYUM Artist",
            ))

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    ]
    for loc, lastmod, freq, prio, img_loc, img_title in entries:
        img_xml = ""
        if img_loc:
            img_xml = (
                f"<image:image><image:loc>{html.escape(img_loc, quote=False)}</image:loc>"
                f"<image:title>{html.escape(img_title[:160], quote=False)}</image:title></image:image>"
            )
        lines.append(
            f"  <url><loc>{html.escape(loc, quote=False)}</loc>"
            f"<lastmod>{lastmod}</lastmod>"
            f"<changefreq>{freq}</changefreq>"
            f"<priority>{prio}</priority>"
            f"{img_xml}</url>"
        )
    lines.append("</urlset>")
    return "\n".join(lines)


@router.get("/sitemap.xml")
async def sitemap_xml(
    services: ServicesDep,
    request: Request,
    site: Annotated[str | None, Query(max_length=120)] = None,
    page: Annotated[int | None, Query(ge=1, le=50)] = None,
) -> Response:
    resolved_site = resolve_site_origin(site, request)
    xml = await build_sitemap_xml(services, site_url=resolved_site, page=page)
    return Response(
        xml,
        media_type="application/xml; charset=utf-8",
        headers={"Cache-Control": "public, max-age=600", "X-Content-Type-Options": "nosniff"},
    )


def render_card(
    title: str,
    artist: str,
    cover: bytes | None,
    *,
    badge: str = "",
    subtitle: str = "",
    site_label: str = "KYUM.UZ",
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
        backdrop = ImageOps.fit(cover_img, (1200, 630)).filter(ImageFilter.GaussianBlur(radius=42))
        backdrop = ImageEnhance.Brightness(backdrop).enhance(0.28)
        backdrop = ImageEnhance.Color(backdrop).enhance(1.25)
        overlay = Image.new("RGBA", (1200, 630), (14, 13, 11, 168))
        image = Image.alpha_composite(backdrop.convert("RGBA"), overlay)
    else:
        try:
            with Image.open(Path(__file__).resolve().parents[2] / "assets" / "og-background.jpg") as background:
                image = ImageOps.fit(background.convert("RGB"), (1200, 630)).convert("RGBA")
        except OSError:
            image = Image.new("RGBA", (1200, 630), (14, 13, 11, 255))

    glow = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow)
    glow_draw.ellipse((20, 40, 520, 540), fill=(232, 163, 61, 34))
    glow_draw.ellipse((780, -80, 1320, 460), fill=(232, 163, 61, 22))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=55))
    image = Image.alpha_composite(image, glow)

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
    shadow = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (cover_box[0] + 6, cover_box[1] + 14, cover_box[0] + cover_size + 6, cover_box[1] + cover_size + 14),
        radius=28,
        fill=(0, 0, 0, 165),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=18))
    image = Image.alpha_composite(image, shadow)

    ui = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    draw = ImageDraw.Draw(ui)

    if cover_img is not None:
        fitted = ImageOps.fit(cover_img, (cover_size, cover_size)).convert("RGBA")
        mask = Image.new("L", (cover_size, cover_size), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, cover_size - 1, cover_size - 1), radius=26, fill=255)
        ui.paste(fitted, cover_box, mask)
    else:
        draw.rounded_rectangle(
            (cover_box[0], cover_box[1], cover_box[0] + cover_size, cover_box[1] + cover_size),
            radius=26,
            fill=(24, 22, 18, 240),
        )
        bars = [(0, 44), (30, 88), (60, 128), (90, 84), (120, 44)]
        cx = cover_box[0] + cover_size // 2 - 60
        cy = cover_box[1] + cover_size // 2
        for bx, bh in bars:
            draw.rounded_rectangle(
                (cx + bx - 6, cy - bh // 2, cx + bx + 6, cy + bh // 2),
                radius=6,
                fill=(232, 163, 61, 235),
            )

    draw.rounded_rectangle(
        (cover_box[0], cover_box[1], cover_box[0] + cover_size, cover_box[1] + cover_size),
        radius=26,
        outline=(255, 244, 224, 56),
        width=2,
    )

    text_x = 516
    max_w = 624

    if badge:
        badge_font = font(17, bold=True)
        badge_text = badge[:60].upper()
        bw = min(max_w, int(draw.textlength(badge_text, font=badge_font)) + 30)
        draw.rounded_rectangle(
            (text_x, 76, text_x + bw, 114),
            radius=19,
            fill=(232, 163, 61, 38),
            outline=(232, 163, 61, 160),
            width=2,
        )
        draw.text((text_x + 15, 85), badge_text, font=badge_font, fill=(245, 198, 114, 255))

    def draw_wrapped(text: str, start_y: int, size: int, max_lines: int, color: tuple[int, int, int, int], *, bold: bool = False) -> int:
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
    after_title_y = draw_wrapped(title[:180], title_y, 46, 3, (250, 245, 236, 255), bold=True)
    artist_y = max(after_title_y + 14, 342)
    draw_wrapped(artist[:120], artist_y, 30, 1, (222, 215, 201, 255))
    if subtitle:
        draw_wrapped(subtitle[:120], artist_y + 48, 21, 1, (175, 168, 154, 255))

    draw.line((60, 524, 1140, 524), fill=(255, 244, 224, 34), width=1)

    draw.rounded_rectangle((60, 546, 102, 588), radius=10, fill=(232, 163, 61, 255))
    for idx_b, bh in enumerate((12, 20, 26, 18, 12)):
        bx = 69 + idx_b * 6
        by = 567 - bh // 2
        draw.rounded_rectangle((bx, by, bx + 3, by + bh), radius=1, fill=(26, 20, 8, 255))

    draw.text((116, 551), "KYUM", font=font(28, bold=True), fill=(245, 240, 230, 255))
    footer_text = f"{site_label}  ·  LISTEN NOW"
    footer_font = font(18, bold=True)
    fw = int(draw.textlength(footer_text, font=footer_font))
    draw.text((max(620, 1140 - fw), 557), footer_text, font=footer_font, fill=(185, 178, 164, 255))

    composed = Image.alpha_composite(image, ui).convert("RGB")
    output = io.BytesIO()
    composed.save(output, "PNG", optimize=True)
    return output.getvalue()


@router.get("/og.png")
async def og_image(
    services: ServicesDep,
    request: Request,
    kind: Annotated[str, Query(pattern="^(track|playlist|artist|genre|page|site)$")] = "site",
    id: Annotated[str, Query(max_length=64)] = "",
    title: Annotated[str, Query(max_length=120)] = "",
    artist: Annotated[str, Query(max_length=90)] = "",
    site: Annotated[str | None, Query(max_length=120)] = None,
) -> Response:
    resolved_site = resolve_site_origin(site, request)
    site_label = (urlparse(resolved_site).hostname or "kyum.uz").upper()
    cache_key = f"{site_label}:{kind}:{id}:{title}:{artist}"

    async def _build() -> bytes:
        if kind == "site":
            result: dict[str, Any] = {
                "title": title or "Music, everywhere",
                "artist": artist or "KYUM",
                "cover_id": None,
            }
            badge = "FREE STREAMING PLAYER"
            subtitle = "Search, discover and listen across every device"
        elif kind == "page":
            result = await metadata(services, "page", id or "home")
            if title:
                result["title"] = title
            if artist:
                result["artist"] = artist
            badge = str(result.get("badge") or "KYUM")
            subtitle = f"Stream online at {site_label.lower()}"
        elif kind == "genre":
            result = await metadata(services, "genre", id or "pop")
            if title:
                result["title"] = title
            if artist:
                result["artist"] = artist
            badge = str(result.get("badge") or "GENRE")
            subtitle = "Curated songs, artists and mixes"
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
            site_label=site_label,
        )

    body = await _OG_CACHE.through(cache_key, _build)
    return Response(
        body,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff"},
    )


async def share_page_response(
    services: Any,
    kind: str,
    item_id: str,
    request: Request,
    *,
    site_url: str | None = None,
) -> Response:
    if kind not in {"track", "artist", "playlist"}:
        raise NotFound("Page not found.")
    base = resolve_site_origin(site_url, request)
    canonical = f"{base}/{kind}/{quote(item_id, safe='')}"
    ua = request.headers.get("user-agent", "")
    if not _BOT_UA.search(ua):
        return RedirectResponse(canonical, status_code=302)

    data = await metadata(services, kind, item_id)
    title = str(data.get("title") or "KYUM")
    artist = str(data.get("artist") or "KYUM")
    full_title = f"{title} — {artist} · KYUM" if kind != "artist" else f"{title} · KYUM"
    description = (
        str(data.get("description") or "").strip()
        or f"Listen to {title} by {artist} on KYUM — stream music, charts and playlists online."
    )
    og_type = "music.song" if kind == "track" else ("music.playlist" if kind == "playlist" else "profile")
    og_img = f"{base}/og/{kind}/{quote(item_id, safe='')}.png"
    ld = {
        "@context": "https://schema.org",
        "@type": "MusicRecording" if kind == "track" else ("MusicPlaylist" if kind == "playlist" else "MusicGroup"),
        "name": title,
        "url": canonical,
        "image": og_img,
    }
    ld_json = json.dumps(ld).replace("<", "\\u003c")
    esc = html.escape
    body = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{esc(full_title)}</title>
  <meta name="description" content="{esc(description)}" />
  <meta name="robots" content="index,follow,max-image-preview:large" />
  <link rel="canonical" href="{esc(canonical)}" />
  <meta property="og:site_name" content="KYUM" />
  <meta property="og:type" content="{esc(og_type)}" />
  <meta property="og:title" content="{esc(full_title)}" />
  <meta property="og:description" content="{esc(description)}" />
  <meta property="og:url" content="{esc(canonical)}" />
  <meta property="og:image" content="{esc(og_img)}" />
  <meta property="og:image:secure_url" content="{esc(og_img)}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="{esc(full_title)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{esc(full_title)}" />
  <meta name="twitter:description" content="{esc(description)}" />
  <meta name="twitter:image" content="{esc(og_img)}" />
  <script type="application/ld+json">{ld_json}</script>
</head>
<body>
  <main>
    <h1>{esc(title)}</h1>
    <p>{esc(artist)}</p>
    <p>{esc(description)}</p>
    <a href="{esc(canonical)}">Open on KYUM</a>
  </main>
</body>
</html>"""
    return HTMLResponse(body, headers={"Cache-Control": "public, max-age=300"})
