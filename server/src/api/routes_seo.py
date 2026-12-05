"""Public share metadata, auto-generated branded OpenGraph cards, zero-worker share pages & dynamic XML sitemap."""
from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import html
import io
import json
import os
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import HTMLResponse

from ..core.cache import SwrCache
from ..core.errors import NotFound
from ..services.artwork import open_remote
from ..services.catalog.genres import GENRES, genre_by_slug
from ..services.catalog.ids import validate_artist_id, validate_track_id
from .deps import ServicesDep, _need

router = APIRouter()

_OG_CACHE = SwrCache(ttl=3600, stale=3600, max_items=600)
_DEFAULT_SITE = (os.environ.get("PUBLIC_SITE_URL") or "https://auralis.vebox.uz").strip().rstrip("/")
_DEFAULT_API = (
    os.environ.get("PUBLIC_API_ORIGIN")
    or os.environ.get("PUBLIC_API_BASE")
    or "https://base.vebox.uz"
).strip().rstrip("/")

_STATIC_PATHS: tuple[tuple[str, str, str], ...] = (
    ("/", "daily", "1.0"),
    ("/charts", "hourly", "0.9"),
    ("/genres", "weekly", "0.8"),
    ("/search", "daily", "0.8"),
    ("/recognize", "weekly", "0.7"),
    ("/about", "monthly", "0.5"),
    ("/privacy", "monthly", "0.3"),
    ("/terms", "monthly", "0.3"),
    ("/dmca", "monthly", "0.3"),
)

_PAGE_CARDS: dict[str, tuple[str, str, str, str]] = {
    "home": ("Music, everywhere", "Auralis", "STREAMING PLAYER", "Search, discover and stream music seamlessly"),
    "charts": ("Top Charts", "Auralis", "TRENDING NOW", "Most played songs and rising releases right now"),
    "genres": ("Browse Genres", "Auralis", "GENRE CATALOGUE", "Uzbek pop, electronic, lo-fi, hip-hop, jazz and more"),
    "search": ("Search Songs & Artists", "Auralis", "INSTANT SEARCH", "Find tracks, artists and curated playlists"),
    "recognize": ("Identify Any Song", "Auralis", "AUDIO RECOGNITION", "Listen to what is playing around you in seconds"),
    "library": ("Your Music Library", "Auralis", "LIBRARY", "Saved tracks, playlists and listening history"),
    "about": ("About Auralis", "Auralis", "PLATFORM", "Fast, clean, distraction-free music streaming"),
}


def _format_duration_ms(duration_ms: int) -> str:
    if duration_ms <= 0:
        return ""
    total_s = int(duration_ms // 1000)
    hours, rem = divmod(total_s, 3600)
    minutes, seconds = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{seconds:02d}"
    return f"{minutes}:{seconds:02d}"


def _iso_duration_ms(duration_ms: int) -> str:
    if duration_ms <= 0:
        return ""
    total_s = max(1, int(duration_ms // 1000))
    minutes, seconds = divmod(total_s, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"PT{hours}H{minutes}M{seconds}S"
    return f"PT{minutes}M{seconds}S"


def _format_count(value: int) -> str:
    if value <= 0:
        return ""
    if value >= 1_000_000:
        return f"{value / 1_000_000:.1f}M"
    if value >= 1_000:
        return f"{value / 1_000:.1f}K"
    return str(value)


def _site_origin(services: Any) -> str:
    raw = getattr(getattr(services, "settings", None), "public_site_origin", "") or _DEFAULT_SITE
    val = str(raw).strip().rstrip("/")
    return val if val.startswith(("http://", "https://")) else _DEFAULT_SITE


def _api_origin(services: Any, request: Request | None = None) -> str:
    if request is not None:
        host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
        proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "https").split(",")[0].strip()
        if host and not host.endswith(".hf.space") and not host.startswith(("127.0.0.1", "localhost", "0.0.0.0")):
            return f"{proto}://{host}"
        if host.startswith(("127.0.0.1", "localhost")):
            return f"{request.url.scheme}://{host}"
    raw = getattr(getattr(services, "settings", None), "public_api_origin", "") or _DEFAULT_API
    val = str(raw).strip().rstrip("/")
    return val if val.startswith(("http://", "https://")) else _DEFAULT_API


async def metadata(services: Any, kind: str, item_id: str) -> dict[str, Any]:
    if kind == "genre":
        g = genre_by_slug(item_id.strip().lower())
        return {
            "kind": "genre",
            "id": g["slug"],
            "title": g["name"],
            "artist": "Auralis Genre",
            "description": g["blurb"],
            "cover_id": None,
            "genre": g["name"],
        }
    if kind == "page":
        slug = (item_id or "home").strip().lower()
        t, a, badge, desc = _PAGE_CARDS.get(slug, _PAGE_CARDS["home"])
        return {
            "kind": "page",
            "id": slug,
            "title": t,
            "artist": a,
            "badge": badge,
            "description": desc,
            "cover_id": None,
        }

    catalog = _need(services.catalog, "catalogue")
    if kind == "track":
        track = await catalog.get_track(validate_track_id(item_id))
        artist_obj = track.get("artist") or {}
        return {
            "kind": "track",
            "id": str(track["id"]),
            "title": track["title"],
            "artist": artist_obj.get("username") or "Auralis",
            "artist_id": artist_obj.get("id") or "",
            "cover_id": str(track["id"]),
            "duration_ms": int(track.get("duration_ms") or 0),
            "genre": track.get("genre") or "",
            "playback_count": int(track.get("playback_count") or 0),
            "description": (track.get("description") or "").strip(),
        }
    if kind == "playlist" and item_id.isdigit() and len(item_id) <= 20:
        playlist = await catalog.get_playlist(item_id)
        tracks = playlist.get("tracks") or []
        return {
            "kind": "playlist",
            "id": item_id,
            "title": playlist["title"],
            "artist": (playlist.get("artist") or {}).get("username") or "Auralis",
            "cover_id": str(tracks[0]["id"]) if tracks else None,
            "remote_artwork": str(playlist.get("artwork") or ""),
            "track_count": len(tracks),
            "duration_ms": int(playlist.get("duration_ms") or 0),
            "description": (playlist.get("description") or "").strip(),
        }
    if kind == "artist":
        artist = await catalog.get_artist(validate_artist_id(item_id))
        return {
            "kind": "artist",
            "id": str(artist.get("id") or item_id),
            "title": artist.get("username") or "Artist",
            "artist": "Artist on Auralis",
            "artist_id": item_id,
            "track_count": int(artist.get("track_count") or 0),
            "followers_count": int(artist.get("followers_count") or 0),
            "description": (artist.get("bio") or "").strip(),
        }
    raise NotFound("Page not found.")


@router.get("/seo/{kind}/{item_id}")
async def share_metadata(services: ServicesDep, kind: str, item_id: str, response: Response) -> dict[str, Any]:
    result = await metadata(services, kind, item_id)
    response.headers["Cache-Control"] = "public, max-age=600, stale-while-revalidate=3600"
    response.headers["CDN-Cache-Control"] = "public, max-age=3600"
    return result


@router.get("/seo/sitemap")
async def sitemap_entries(services: ServicesDep, response: Response) -> dict[str, Any]:
    db = _need(services.db, "database")
    track_rows = await db.read(lambda c: c.execute("SELECT id,last_seen FROM tracks ORDER BY last_seen DESC LIMIT 5000").fetchall())
    artist_rows = await db.read(lambda c: c.execute("SELECT id,last_seen FROM artists ORDER BY last_seen DESC LIMIT 1000").fetchall())
    response.headers["Cache-Control"] = "public, max-age=1800"
    response.headers["CDN-Cache-Control"] = "public, max-age=3600"
    return {
        "items": [{"path": "/track/" + row["id"], "updated_at": row["last_seen"]} for row in track_rows],
        "artists": [{"path": "/artist/" + row["id"], "updated_at": row["last_seen"]} for row in artist_rows],
        "genres": [{"path": "/genre/" + g["slug"]} for g in GENRES],
    }


async def build_sitemap_xml(services: Any, site_url: str | None = None) -> str:
    base = (site_url or _site_origin(services)).strip().rstrip("/")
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
        headers={
            "Cache-Control": "public, max-age=1800, stale-while-revalidate=86400",
            "CDN-Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
        },
    )


def _deterministic_palette(seed_text: str) -> tuple[tuple[int, int, int], tuple[int, int, int]]:
    digest = hashlib.blake2b(seed_text.encode("utf-8", "ignore"), digest_size=8).digest()
    palettes = (
        ((44, 30, 14), (232, 163, 61)),
        ((24, 34, 48), (94, 168, 236)),
        ((38, 24, 44), (210, 128, 224)),
        ((20, 40, 34), (88, 198, 158)),
        ((46, 24, 24), (234, 116, 102)),
    )
    return palettes[digest[0] % len(palettes)]


def render_card(
    title: str,
    artist: str,
    cover: bytes | None,
    *,
    badge: str = "",
    subtitle: str = "",
    domain_label: str = "AURALIS.VEBOX.UZ",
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

    bg_dark, accent_rgb = _deterministic_palette(f"{artist}|{title}")

    if cover_img is not None:
        backdrop = ImageOps.fit(cover_img, (1200, 630)).filter(ImageFilter.GaussianBlur(radius=44))
        backdrop = ImageEnhance.Brightness(backdrop).enhance(0.28)
        backdrop = ImageEnhance.Color(backdrop).enhance(1.28)
        overlay = Image.new("RGBA", (1200, 630), (14, 13, 11, 168))
        image = Image.alpha_composite(backdrop.convert("RGBA"), overlay).convert("RGB")
    else:
        try:
            with Image.open(Path(__file__).resolve().parents[2] / "assets" / "og-background.jpg") as background:
                image = ImageOps.fit(background.convert("RGB"), (1200, 630))
        except OSError:
            image = Image.new("RGB", (1200, 630), "#12110f")

    # Ambient brand saffron + cover-harmony glow
    glow = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow)
    glow_draw.ellipse((20, 40, 520, 540), fill=(*accent_rgb, 42))
    glow_draw.ellipse((760, -80, 1320, 460), fill=(232, 163, 61, 28))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=58))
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

    cover_box = (60, 70)
    cover_size = 412

    # Vinyl disc peeking softly from the right edge of the sleeve for music-brand feel
    vinyl_cx = cover_box[0] + cover_size + 18
    vinyl_cy = cover_box[1] + cover_size // 2
    vinyl_r = 176
    vinyl_layer = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    vd = ImageDraw.Draw(vinyl_layer)
    vd.ellipse((vinyl_cx - vinyl_r, vinyl_cy - vinyl_r, vinyl_cx + vinyl_r, vinyl_cy + vinyl_r), fill=(18, 17, 15, 225), outline=(255, 244, 224, 34), width=2)
    for ring in (148, 120, 92):
        vd.ellipse((vinyl_cx - ring, vinyl_cy - ring, vinyl_cx + ring, vinyl_cy + ring), outline=(255, 244, 224, 16), width=1)
    vd.ellipse((vinyl_cx - 48, vinyl_cy - 48, vinyl_cx + 48, vinyl_cy + 48), fill=(232, 163, 61, 220))
    vd.ellipse((vinyl_cx - 12, vinyl_cy - 12, vinyl_cx + 12, vinyl_cy + 12), fill=(18, 17, 15, 255))
    image = Image.alpha_composite(image.convert("RGBA"), vinyl_layer).convert("RGB")

    # Soft drop shadow behind the cover art sleeve
    shadow = Image.new("RGBA", (1200, 630), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (cover_box[0] + 6, cover_box[1] + 14, cover_box[0] + cover_size + 6, cover_box[1] + cover_size + 14),
        radius=28,
        fill=(0, 0, 0, 175),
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
        # Rich deterministic gradient tile with waveform emblem + initials
        tile = Image.new("RGBA", (cover_size, cover_size), (*bg_dark, 255))
        td = ImageDraw.Draw(tile)
        td.ellipse((-60, -60, cover_size - 40, cover_size - 40), fill=(*accent_rgb, 64))
        bars = [(0, 48), (30, 96), (60, 138), (90, 90), (120, 50)]
        cx = cover_size // 2 - 60
        cy = cover_size // 2
        for bx, bh in bars:
            td.rounded_rectangle(
                (cx + bx - 7, cy - bh // 2, cx + bx + 7, cy + bh // 2),
                radius=7,
                fill=(232, 163, 61, 235),
            )
        mask = Image.new("L", (cover_size, cover_size), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, cover_size - 1, cover_size - 1), radius=26, fill=255)
        image.paste(tile.convert("RGB"), cover_box, mask)
        draw = ImageDraw.Draw(image, "RGBA")

    draw.rounded_rectangle(
        (cover_box[0], cover_box[1], cover_box[0] + cover_size, cover_box[1] + cover_size),
        radius=26,
        outline=(255, 244, 224, 58),
        width=2,
    )

    text_x = 536
    max_w = 604

    if badge:
        badge_font = font(18, bold=True)
        badge_text = badge[:60].upper()
        bw = min(max_w, int(draw.textlength(badge_text, font=badge_font)) + 28)
        draw.rounded_rectangle(
            (text_x, 74, text_x + bw, 112),
            radius=19,
            fill=(232, 163, 61, 44),
            outline=(232, 163, 61, 148),
            width=1,
        )
        draw.text((text_x + 14, 82), badge_text, font=badge_font, fill="#f2ba63")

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

    title_y = 134 if badge else 108
    after_title_y = draw_wrapped(title[:180], title_y, 44, 3, "#faf5ec", bold=True)
    artist_y = max(after_title_y + 12, 326)
    draw_wrapped(artist[:120], artist_y, 29, 1, "#e6dfd1")
    if subtitle:
        draw_wrapped(subtitle[:120], artist_y + 44, 20, 1, "#b4ad9f")

    # Decorative equalizer waveform strip on right side above footer
    wave_y = 468
    digest = hashlib.blake2b(f"{title}|{artist}".encode("utf-8", "ignore"), digest_size=28).digest()
    for idx_w in range(28):
        bh = 10 + (digest[idx_w] % 28)
        wx = text_x + idx_w * 18
        active_bar = idx_w < 11
        bar_fill = (232, 163, 61, 215) if active_bar else (255, 244, 224, 52)
        draw.rounded_rectangle((wx, wave_y - bh // 2, wx + 6, wave_y + bh // 2), radius=3, fill=bar_fill)

    draw.line((60, 524, 1140, 524), fill=(255, 244, 224, 34), width=1)

    # Brand waveform badge at bottom-left
    draw.rounded_rectangle((60, 546, 102, 588), radius=10, fill="#e8a33d")
    for idx_b, bh in enumerate((12, 20, 26, 18, 12)):
        bx = 69 + idx_b * 6
        by = 567 - bh // 2
        draw.rounded_rectangle((bx, by, bx + 3, by + bh), radius=1, fill="#1a1408")

    draw.text((116, 551), "AURALIS", font=font(28, bold=True), fill="#f5f0e6")
    cta = f"{domain_label.upper()}  ·  LISTEN NOW"
    cta_font = font(18, bold=True)
    cta_w = int(draw.textlength(cta, font=cta_font))
    draw.text((max(420, 1140 - cta_w), 557), cta, font=cta_font, fill="#c4bdb0")

    output = io.BytesIO()
    image.save(output, "PNG", optimize=True)
    return output.getvalue()


async def _resolve_cover_bytes(services: Any, result: dict[str, Any]) -> bytes | None:
    if not services.artwork:
        return None
    try:
        if result.get("cover_id"):
            art = await asyncio.wait_for(services.artwork.track_art(str(result["cover_id"]), "lg"), 3.5)
            if art.content_type != "image/svg+xml":
                return art.body
        if result.get("artist_id"):
            art = await asyncio.wait_for(services.artwork.artist_art(str(result["artist_id"]), "lg"), 3.5)
            if art.content_type != "image/svg+xml":
                return art.body
        remote_art = str(result.get("remote_artwork") or "")
        if remote_art.startswith("/api/v1/art/u/"):
            parts = remote_art.rstrip("/").split("/")
            if len(parts) >= 2:
                url = open_remote(parts[-2], parts[-1], services.settings.session_secret)
                if url:
                    art = await asyncio.wait_for(services.artwork.remote_art(url, "lg"), 3.5)
                    if art.content_type != "image/svg+xml":
                        return art.body
    except Exception:
        return None
    return None


@router.get("/og.png")
async def og_image(
    services: ServicesDep,
    kind: Annotated[str, Query(pattern="^(track|playlist|artist|genre|page|site)$")] = "site",
    id: Annotated[str, Query(max_length=80)] = "",
    title: Annotated[str, Query(max_length=160)] = "",
    artist: Annotated[str, Query(max_length=120)] = "",
) -> Response:
    cache_key = f"{kind}:{id}:{title[:60]}:{artist[:60]}"
    site_host = _site_origin(services).partition("://")[2] or "auralis.vebox.uz"

    async def _build() -> bytes:
        cover: bytes | None = None
        if kind == "site":
            card_title = title.strip() or "Music, everywhere"
            card_artist = artist.strip() or "Auralis"
            badge = "STREAMING PLAYER"
            subtitle = "Search, discover and listen across every device"
        else:
            try:
                result = await metadata(services, kind, id)
            except Exception:
                if not title.strip():
                    result = {"title": "Music, everywhere", "artist": "Auralis", "cover_id": None}
                else:
                    result = {"title": title.strip(), "artist": artist.strip() or "Auralis", "cover_id": None}
            card_title = str(result.get("title") or title or "Auralis")
            card_artist = str(result.get("artist") or artist or "Auralis")
            if result.get("badge"):
                badge = str(result["badge"])
            else:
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
            if result.get("description") and not sub_parts:
                sub_parts.append(str(result["description"])[:90])
            subtitle = " · ".join(sub_parts)
            cover = await _resolve_cover_bytes(services, result)

        return await asyncio.to_thread(
            render_card,
            card_title,
            card_artist,
            cover,
            badge=badge,
            subtitle=subtitle,
            domain_label=site_host,
        )

    body = await _OG_CACHE.through(cache_key, _build)
    return Response(
        body,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
            "CDN-Cache-Control": "public, max-age=604800",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "X-Content-Type-Options": "nosniff",
        },
    )


def _build_share_jsonld(meta: dict[str, Any], canonical_url: str, og_image_url: str, site_base: str) -> str:
    kind = meta.get("kind") or "site"
    title = str(meta.get("title") or "Auralis")
    artist = str(meta.get("artist") or "Auralis")
    graph: list[dict[str, Any]] = [
        {
            "@type": "WebSite",
            "@id": f"{site_base}/#website",
            "url": f"{site_base}/",
            "name": "Auralis",
            "potentialAction": {
                "@type": "SearchAction",
                "target": f"{site_base}/search?q={{search_term_string}}",
                "query-input": "required name=search_term_string",
            },
        }
    ]
    if kind == "track":
        node: dict[str, Any] = {
            "@type": "MusicRecording",
            "@id": f"{canonical_url}#recording",
            "name": title,
            "url": canonical_url,
            "image": og_image_url,
            "byArtist": {
                "@type": "MusicGroup",
                "name": artist,
                **(
                    {"url": f"{site_base}/artist/{meta['artist_id']}"}
                    if meta.get("artist_id")
                    else {}
                ),
            },
        }
        iso_dur = _iso_duration_ms(int(meta.get("duration_ms") or 0))
        if iso_dur:
            node["duration"] = iso_dur
        if meta.get("genre"):
            node["genre"] = str(meta["genre"])
        graph.append(node)
    elif kind == "artist":
        graph.append(
            {
                "@type": "MusicGroup",
                "@id": f"{canonical_url}#artist",
                "name": title,
                "url": canonical_url,
                "image": og_image_url,
            }
        )
    elif kind == "playlist":
        graph.append(
            {
                "@type": "MusicPlaylist",
                "@id": f"{canonical_url}#playlist",
                "name": title,
                "url": canonical_url,
                "image": og_image_url,
                "numTracks": int(meta.get("track_count") or 0),
            }
        )
    payload = json.dumps({"@context": "https://schema.org", "@graph": graph}, ensure_ascii=False)
    return payload.replace("<", "\\u003c")


async def render_share_html(services: Any, request: Request, kind: str, item_id: str) -> HTMLResponse:
    """Server-rendered OpenGraph + JSON-LD share card (zero Cloudflare Workers).

    Social/search crawlers (Telegram, WhatsApp, Facebook, X/Twitter, Discord, Google)
    receive complete ``og:image`` (1200x630 PNG with track artwork + title + Auralis
    brand) and Schema.org structured data, while human browsers seamlessly open the
    canonical app route on ``PUBLIC_SITE_URL`` without losing history or blocking UI.
    """
    site_base = _site_origin(services)
    api_base = _api_origin(services, request)
    allowed_kinds = {"track", "artist", "playlist", "genre"}
    clean_kind = kind.strip().lower()
    if clean_kind not in allowed_kinds:
        raise NotFound("Page not found.")

    try:
        meta = await metadata(services, clean_kind, item_id)
    except NotFound:
        meta = {
            "kind": clean_kind,
            "id": item_id,
            "title": "Listen on Auralis",
            "artist": "Auralis",
            "description": "Stream songs, artists and playlists on Auralis.",
        }

    safe_id = quote(str(meta.get("id") or item_id), safe="")
    canonical_url = f"{site_base}/{clean_kind}/{safe_id}"
    og_image_url = (
        f"{api_base}/api/v1/og.png?kind={quote(clean_kind)}&id={safe_id}"
        f"&title={quote(str(meta.get('title') or '')[:100])}"
        f"&artist={quote(str(meta.get('artist') or '')[:80])}"
    )

    if clean_kind == "track":
        full_title = f"{meta['title']} — {meta['artist']} · Auralis"
        desc_parts = [f"Listen to {meta['title']} by {meta['artist']} on Auralis."]
        if meta.get("genre"):
            desc_parts.append(f"Genre: {meta['genre']}.")
        if meta.get("duration_ms"):
            desc_parts.append(f"Duration: {_format_duration_ms(int(meta['duration_ms']))}.")
        description = " ".join(desc_parts)
        og_type = "music.song"
    elif clean_kind == "artist":
        full_title = f"{meta['title']} · Auralis"
        description = str(meta.get("description") or f"Listen to top tracks by {meta['title']} on Auralis.")
        og_type = "profile"
    elif clean_kind == "playlist":
        full_title = f"{meta['title']} — Playlist by {meta['artist']} · Auralis"
        description = str(meta.get("description") or f"Stream {meta['title']} ({meta.get('track_count', 0)} tracks) on Auralis.")
        og_type = "music.playlist"
    else:
        full_title = f"{meta['title']} · Auralis"
        description = str(meta.get("description") or f"Explore {meta['title']} tracks on Auralis.")
        og_type = "website"

    esc_title = html.escape(full_title, quote=True)
    esc_desc = html.escape(description[:240], quote=True)
    esc_canon = html.escape(canonical_url, quote=True)
    esc_og_img = html.escape(og_image_url, quote=True)
    json_ld = _build_share_jsonld(meta, canonical_url, og_image_url, site_base)
    js_target = json.dumps(canonical_url)

    doc = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{esc_title}</title>
  <meta name="description" content="{esc_desc}" />
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
  <link rel="canonical" href="{esc_canon}" />
  <meta property="og:site_name" content="Auralis" />
  <meta property="og:type" content="{og_type}" />
  <meta property="og:title" content="{esc_title}" />
  <meta property="og:description" content="{esc_desc}" />
  <meta property="og:url" content="{esc_canon}" />
  <meta property="og:image" content="{esc_og_img}" />
  <meta property="og:image:secure_url" content="{esc_og_img}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="{esc_title}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{esc_title}" />
  <meta name="twitter:description" content="{esc_desc}" />
  <meta name="twitter:image" content="{esc_og_img}" />
  <script type="application/ld+json">{json_ld}</script>
  <script>
    (function () {{
      var ua = (navigator.userAgent || '').toLowerCase();
      if (!/(bot|crawler|spider|telegram|whatsapp|facebookexternalhit|twitterbot|discordbot|slackbot|linkedinbot|vkshare|pinterest)/i.test(ua)) {{
        window.location.replace({js_target});
      }}
    }})();
  </script>
  <style>
    body {{ margin: 0; min-height: 100vh; display: grid; place-items: center; background: #12110f; color: #f5f0e6; font-family: system-ui, -apple-system, sans-serif; padding: 24px; }}
    .card {{ max-width: 520px; width: 100%; background: #1b1916; border: 1px solid rgba(255,244,224,.1); border-radius: 20px; padding: 20px; text-align: center; box-shadow: 0 24px 60px rgba(0,0,0,.45); }}
    .card img {{ width: 100%; height: auto; border-radius: 12px; display: block; margin-bottom: 16px; }}
    .card h1 {{ font-size: 20px; margin: 0 0 8px; }}
    .card p {{ font-size: 14px; color: #b9b2a4; margin: 0 0 18px; }}
    .btn {{ display: inline-block; background: #e8a33d; color: #1a1408; font-weight: 600; text-decoration: none; padding: 11px 22px; border-radius: 999px; }}
  </style>
</head>
<body>
  <main class="card">
    <img src="{esc_og_img}" alt="{esc_title}" width="1200" height="630" />
    <h1>{esc_title}</h1>
    <p>{esc_desc}</p>
    <a class="btn" href="{esc_canon}">Listen on Auralis</a>
  </main>
</body>
</html>"""
    return HTMLResponse(
        doc,
        headers={
            "Cache-Control": "public, max-age=600, stale-while-revalidate=86400",
            "CDN-Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/share/{kind}/{item_id}", include_in_schema=False)
async def api_share_card(services: ServicesDep, request: Request, kind: str, item_id: str) -> HTMLResponse:
    return await render_share_html(services, request, kind, item_id)
