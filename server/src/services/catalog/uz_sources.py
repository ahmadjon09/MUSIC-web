"""Uzbek music sources: uzmusic.net, navolar.com, uzmp3.net, freemuz.net, quvonch.com/uzbmp3.com.

Each adapter returns parser.Row objects so they flow through the normal catalog
pipeline. All requests are public, rate-limited, cached, and guarded by
assert_public_url. Failures degrade to empty lists.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

import httpx

from ...core.cache import SwrCache
from ...core.netsafe import assert_public_url
from .parser import Row
from .text import clean

log = logging.getLogger("auralis.uz")

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
TIMEOUT = httpx.Timeout(12.0, connect=6.0)


def _safe_key(prefix: str, *parts: str) -> str:
    raw = ":".join(p for p in parts if p)
    h = hashlib.sha1(raw.encode("utf-8", "ignore")).hexdigest()[:16]
    return f"{prefix}:{h}"


def _dur_seconds(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, (int, float)):
        v = int(value)
        return v // 1000 if v > 10000 else v
    s = str(value).strip()
    m = re.match(r"^(?:(\d+):)?(\d{1,2}):(\d{2})$", s)
    if m:
        h = int(m.group(1) or 0)
        return h * 3600 + int(m.group(2)) * 60 + int(m.group(3))
    if s.isdigit():
        return _dur_seconds(int(s))
    return 0


def _artist_title(artist: Any, title: Any, fallback: str = "") -> tuple[str, str]:
    a = clean(str(artist or ""))
    t = clean(str(title or fallback or ""))
    if not a and " - " in t:
        left, right = t.split(" - ", 1)
        if left.strip() and right.strip():
            a, t = clean(left), clean(right)
    return a or "Unknown artist", t or "Unknown track"


class _Base:
    name = "base"
    origin = ""

    def __init__(self) -> None:
        self.cache = SwrCache(600, stale=600, keep_on_error=3600, max_items=400)
        self._client: httpx.AsyncClient | None = None
        self._sem = asyncio.Semaphore(2)
        self.last_error: str | None = None
        self.last_ok_at: float | None = None

    async def client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=TIMEOUT,
                follow_redirects=True,
                headers={"User-Agent": UA, "Accept": "application/json, text/html, */*"},
            )
        return self._client

    async def close(self) -> None:
        if self._client and not self._client.is_closed:
            await self._client.aclose()

    async def _get_json(self, url: str, *, params: dict[str, Any] | None = None) -> Any:
        await assert_public_url(url)
        async with self._sem:
            c = await self.client()
            r = await c.get(url, params=params)
            r.raise_for_status()
            self.last_ok_at = time.time()
            self.last_error = None
            return r.json()

    async def _get_text(self, url: str, *, params: dict[str, Any] | None = None) -> str:
        await assert_public_url(url)
        async with self._sem:
            c = await self.client()
            r = await c.get(url, params=params, headers={"User-Agent": UA, "Accept": "text/html,*/*"})
            r.raise_for_status()
            self.last_ok_at = time.time()
            self.last_error = None
            return r.text

    async def search(self, query: str) -> list[Row]:
        raise NotImplementedError


class UzMusicSource(_Base):
    name = "uzmusic"
    origin = "https://uzmusic.net"

    async def search(self, query: str) -> list[Row]:
        q = (query or "").strip()
        if not q:
            return []

        async def build() -> list[Row]:
            rows: list[Row] = []
            try:
                data = await self._get_json(f"{self.origin}/api/search/suggest", params={"q": q})
            except Exception as exc:
                self.last_error = type(exc).__name__
                return []
            items = data if isinstance(data, list) else data.get("tracks") or data.get("items") or data.get("data") or []
            for it in items[:20]:
                if not isinstance(it, dict):
                    continue
                tid = str(it.get("id") or it.get("track_id") or it.get("slug") or "").strip()
                artist, title = _artist_title(it.get("artist") or it.get("artist_name"), it.get("title") or it.get("name"))
                if not tid or not title:
                    continue
                # Resolve stream/source lazily via sources endpoint pattern; store source ref in key/mp3.
                mp3 = ""
                try:
                    src = await self._get_json(f"{self.origin}/api/track/{quote(tid, safe='')}/sources")
                    mp3 = self._pick_mp3(src)
                except Exception:
                    mp3 = ""
                if not mp3:
                    # fallback: maybe item already has url
                    mp3 = str(it.get("url") or it.get("stream") or it.get("mp3") or "")
                if not mp3:
                    continue
                try:
                    await assert_public_url(mp3)
                except Exception:
                    continue
                rows.append(Row(
                    key=_safe_key("uzm", tid, title),
                    title=title,
                    artist=artist,
                    mp3_url=mp3,
                    duration_s=_dur_seconds(it.get("duration") or it.get("duration_ms")),
                    page_path=None,
                    artist_path=None,
                    image_url=str(it.get("image") or it.get("cover") or it.get("artwork") or "") or None,
                ))
            return rows

        return await self.cache.through(f"q:{q.casefold()}", build)

    @staticmethod
    def _pick_mp3(src: Any) -> str:
        if isinstance(src, str):
            return src
        if isinstance(src, list):
            for it in src:
                url = UzMusicSource._pick_mp3(it)
                if url:
                    return url
            return ""
        if isinstance(src, dict):
            for k in ("stream", "stream_url", "url", "mp3", "file", "src", "download"):
                v = src.get(k)
                if isinstance(v, str) and v.startswith("http"):
                    return v
            for k in ("sources", "data", "result", "track"):
                v = src.get(k)
                if v is not None:
                    url = UzMusicSource._pick_mp3(v)
                    if url:
                        return url
        return ""


class NavolarSource(_Base):
    name = "navolar"
    origin = "https://navolar.com"

    async def search(self, query: str) -> list[Row]:
        q = (query or "").strip()
        if not q:
            return []

        async def build() -> list[Row]:
            try:
                html = await self._get_text(f"{self.origin}/qidiruv", params={"q": q})
            except Exception as exc:
                self.last_error = type(exc).__name__
                return []
            return self._parse_rows(html)

        return await self.cache.through(f"q:{q.casefold()}", build)

    def _parse_rows(self, html: str) -> list[Row]:
        rows: list[Row] = []
        seen: set[str] = set()
        patterns = [
            r'https?://[^"\'\s<>]+\.mp3[^"\'\s<>]*',
            r'(?:data-url|data-src|data-mp3|href)=["\']([^"\']+\.mp3[^"\']*)["\']',
        ]
        for pat in patterns:
            for m in re.finditer(pat, html, re.I):
                mp3 = m.group(1) if m.lastindex else m.group(0)
                mp3 = mp3.replace("&amp;", "&").strip()
                if not mp3.startswith("http") or mp3 in seen:
                    continue
                seen.add(mp3)
                start = max(0, m.start() - 700)
                chunk = html[start:m.start()]
                title_m = re.search(r'(?:data-title|title|alt|aria-label)=["\']([^"\']{2,120})["\']', chunk, re.I)
                artist_m = re.search(r'(?:data-artist|artist)=["\']([^"\']{2,120})["\']', chunk, re.I)
                title = clean(title_m.group(1)) if title_m else ""
                artist = clean(artist_m.group(1)) if artist_m else ""
                if not title:
                    name = urlsplit(mp3).path.rsplit("/", 1)[-1].rsplit(".", 1)[0]
                    title = clean(name.replace("-", " ").replace("_", " "))
                artist, title = _artist_title(artist, title)
                rows.append(Row(
                    key=_safe_key("nav", mp3, title),
                    title=title, artist=artist, mp3_url=mp3,
                    duration_s=0, page_path=None, artist_path=None, image_url=None,
                ))
                if len(rows) >= 30:
                    return rows
        return rows


class UzMp3Source(_Base):
    name = "uzmp3"
    origin = "https://uzmp3.net"
    cdn_origin = "https://play.uzmp3.net"

    async def search(self, query: str) -> list[Row]:
        q = (query or "").strip()
        if not q:
            return []

        async def build() -> list[Row]:
            try:
                data = await self._get_json(f"{self.origin}/api/search/suggest", params={"q": q})
            except Exception as exc:
                self.last_error = type(exc).__name__
                return []
            items = data if isinstance(data, list) else data.get("items") or data.get("tracks") or data.get("data") or []
            rows: list[Row] = []
            for it in items[:25]:
                if not isinstance(it, dict):
                    continue
                artist, title = _artist_title(it.get("artist") or it.get("artist_name"), it.get("title") or it.get("name"))
                mp3 = str(it.get("mp3") or it.get("url") or it.get("stream") or it.get("file") or "")
                if not mp3:
                    # try to build from year/slug hint
                    year = str(it.get("year") or "").strip()
                    slug = str(it.get("slug") or it.get("file_slug") or "").strip()
                    if year and slug:
                        mp3 = f"{self.cdn_origin}/mp3/{quote(year, safe='')}/{quote(slug, safe='')}.mp3"
                if not mp3:
                    continue
                try:
                    await assert_public_url(mp3)
                except Exception:
                    continue
                rows.append(Row(
                    key=_safe_key("uz3", mp3, title),
                    title=title, artist=artist, mp3_url=mp3,
                    duration_s=_dur_seconds(it.get("duration") or it.get("duration_ms")),
                    page_path=None, artist_path=None,
                    image_url=str(it.get("image") or it.get("cover") or "") or None,
                ))
            return rows

        return await self.cache.through(f"q:{q.casefold()}", build)


class FreeMuzSource(_Base):
    name = "freemuz"
    origin = "https://freemuz.net"

    async def search(self, query: str) -> list[Row]:
        q = (query or "").strip()
        if not q:
            return []

        async def build() -> list[Row]:
            # freemuz often has search via /index.php?do=search&subaction=search&story=
            try:
                html = await self._get_text(f"{self.origin}/index.php", params={"do": "search", "subaction": "search", "story": q})
            except Exception as exc:
                self.last_error = type(exc).__name__
                return []
            return self._parse_rows(html)

        return await self.cache.through(f"q:{q.casefold()}", build)

    def _parse_rows(self, html: str) -> list[Row]:
        rows: list[Row] = []
        # Look for data-play JSON or direct mp3 links
        for m in re.finditer(r'data-play=["\']([^"\']+)["\']', html, re.I):
            raw = m.group(1).replace("&quot;", '"')
            mp3 = ""
            title = ""
            artist = ""
            try:
                import json
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    mp3 = str(obj.get("url") or obj.get("file") or obj.get("mp3") or "")
                    title = str(obj.get("title") or obj.get("name") or "")
                    artist = str(obj.get("artist") or obj.get("singer") or "")
            except Exception:
                if raw.startswith("http"):
                    mp3 = raw
            if not mp3:
                continue
            start = max(0, m.start() - 600)
            chunk = html[start:m.start()]
            if not title:
                tm = re.search(r'<a[^>]+class="[^"]*(?:track|title)[^"]*"[^>]*>([^<]+)</a>', chunk, re.I)
                if tm:
                    title = clean(tm.group(1))
            artist, title = _artist_title(artist, title, fallback=mp3.rsplit("/", 1)[-1])
            try:
                # can't await here; basic check only
                parts = urlsplit(mp3)
                if parts.scheme not in ("http", "https"):
                    continue
            except Exception:
                continue
            rows.append(Row(key=_safe_key("frz", mp3, title), title=title, artist=artist, mp3_url=mp3,
                            duration_s=0, page_path=None, artist_path=None, image_url=None))
            if len(rows) >= 25:
                break
        if rows:
            return rows
        # fallback: plain mp3 links
        for m in re.finditer(r'https?://[^"\'\s<>]+\.mp3[^"\'\s<>]*', html, re.I):
            mp3 = m.group(0)
            rows.append(Row(key=_safe_key("frz", mp3), title=clean(mp3.rsplit("/",1)[-1].rsplit(".",1)[0].replace("-"," ")),
                            artist="Unknown artist", mp3_url=mp3, duration_s=0))
            if len(rows) >= 20:
                break
        return rows


class QuvonchSource(_Base):
    name = "quvonch"
    origins = ("https://quvonch.com", "https://uzbmp3.com")

    async def search(self, query: str) -> list[Row]:
        q = (query or "").strip()
        if not q:
            return []

        async def build() -> list[Row]:
            rows: list[Row] = []
            for origin in self.origins:
                try:
                    html = await self._get_text(f"{origin}/index.php", params={"do": "search", "subaction": "search", "story": q})
                except Exception as exc:
                    self.last_error = type(exc).__name__
                    continue
                rows.extend(self._parse_rows(html, origin))
            # dedupe
            seen = set()
            out = []
            for r in rows:
                k = (r.artist.casefold(), r.title.casefold())
                if k in seen:
                    continue
                seen.add(k)
                out.append(r)
            return out[:25]

        return await self.cache.through(f"q:{q.casefold()}", build)

    def _parse_rows(self, html: str, origin: str) -> list[Row]:
        rows: list[Row] = []
        for m in re.finditer(r'https?://[^"\'\s<>]+/music/files/[^"\'\s<>]+\.mp3[^"\'\s<>]*', html, re.I):
            mp3 = m.group(0)
            start = max(0, m.start() - 600)
            chunk = html[start:m.start()]
            tm = re.search(r'title=["\']([^"\']+)["\']', chunk, re.I) or re.search(r'<a[^>]*>([^<]{4,120})</a>\s*$', chunk, re.I)
            title = clean(tm.group(1)) if tm else clean(mp3.rsplit("/",1)[-1].rsplit(".",1)[0].replace("_"," ").replace("-"," "))
            artist, title = _artist_title("", title)
            rows.append(Row(key=_safe_key("qvn", mp3, title), title=title, artist=artist, mp3_url=mp3,
                            duration_s=0, page_path=None, artist_path=None, image_url=None))
            if len(rows) >= 20:
                break
        return rows


class UzSourceAggregator:
    """Queries all configured Uzbek sources in parallel and merges rows."""

    def __init__(self) -> None:
        self.sources: list[_Base] = [
            UzMusicSource(),
            NavolarSource(),
            UzMp3Source(),
            FreeMuzSource(),
            QuvonchSource(),
        ]

    async def close(self) -> None:
        await asyncio.gather(*(s.close() for s in self.sources), return_exceptions=True)

    async def search(self, query: str) -> list[Row]:
        q = (query or "").strip()
        if not q:
            return []

        async def one(s: _Base) -> list[Row]:
            try:
                return await asyncio.wait_for(s.search(q), timeout=15.0)
            except Exception as exc:
                s.last_error = type(exc).__name__
                log.warning("uz source failed", extra={"extra_fields": {"source": s.name, "err": s.last_error}})
                return []

        groups = await asyncio.gather(*(one(s) for s in self.sources), return_exceptions=True)
        seen: set[tuple[str, str]] = set()
        out: list[Row] = []
        for g in groups:
            if not isinstance(g, list):
                continue
            for row in g:
                k = (row.artist.casefold(), row.title.casefold())
                if not row.mp3_url or k in seen:
                    continue
                # Basic public URL sanity; full check happens at fetch time.
                parts = urlsplit(row.mp3_url)
                if parts.scheme not in ("http", "https"):
                    continue
                seen.add(k)
                out.append(row)
        return out

    def diagnostics(self) -> dict[str, Any]:
        return {
            s.name: {"last_ok_age_s": round(time.time() - s.last_ok_at, 1) if s.last_ok_at else None, "last_error": s.last_error}
            for s in self.sources
        }
