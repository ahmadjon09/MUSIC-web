"""Optional public-audio search. Only configured public indexes are queried."""
from __future__ import annotations

import asyncio
import os
import dataclasses
import re
from urllib.parse import quote

import httpx

from ...core.cache import SwrCache
from ...core.endpoints import endpoint
from ...core.libraries import extractor
from ...core.netsafe import assert_public_url
from .parser import Row, parse_listing
from .text import clean, similarity

# Apostrophe variants are common in Uzbek artist and track names.
APOSTROPHES = str.maketrans({c: "'" for c in "ʻʼ‘’`ʹ"})
CYRILLIC = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j", "з": "z",
    "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r",
    "с": "s", "т": "t", "у": "u", "ф": "f", "х": "x", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sh",
    "ъ": "'", "ы": "i", "ь": "", "э": "e", "ю": "yu", "я": "ya", "ў": "o'", "қ": "q", "ғ": "g'", "ҳ": "h",
}


def query_variants(query: str) -> list[str]:
    value = " ".join(query.translate(APOSTROPHES).split())
    latin = "".join(CYRILLIC.get(c, c) for c in value.lower())
    # Keep spelling variants distinct, but do not query again just for case.
    variants = []
    for candidate in [value, latin, value.replace("'", "")]:
        if candidate.casefold() not in {v.casefold() for v in variants}:
            variants.append(candidate)
    return variants[:3]


class QuietLog:
    def debug(self, *args, **kwargs): pass
    def warning(self, *args, **kwargs): pass
    def error(self, *args, **kwargs): pass


class ExtendedSource:
    def __init__(self):
        self.cache = SwrCache(900, stale=900, keep_on_error=3600, max_items=300)
        self.client = httpx.AsyncClient(timeout=6, follow_redirects=False)
        self.slots = asyncio.Semaphore(2)

    async def close(self):
        await self.client.aclose()

    def _extract(self, url: str) -> list[Row]:
        with extractor().YoutubeDL({
            "quiet": True, "no_warnings": True, "logger": QuietLog(),
            "skip_download": True, "socket_timeout": 4, "retries": 0,
            "extractor_retries": 0, "playlistend": 6, "format": "bestaudio/best",
        }) as engine:
            info = engine.extract_info(url, download=False) or {}
        rows = []
        for item in info.get("entries") or [info]:
            if not item or not item.get("url") or item.get("vcodec", "none") != "none":
                continue
            title = clean(str(item.get("track") or item.get("title") or ""))
            artist = clean(str(item.get("artist") or item.get("creator") or item.get("uploader") or ""))
            if not artist and " - " in title:
                artist, title = title.split(" - ", 1)
            duration = int(item.get("duration") or 0)
            if not title or duration > 1800:
                continue
            rows.append(Row(key="public:" + str(item.get("webpage_url") or url) + ":" + str(item.get("id") or title), title=title,
                            artist=artist, mp3_url=str(item["url"]), duration_s=duration, image_url=item.get("thumbnail")))
        return rows

    async def _item(self, url: str) -> list[Row]:
        await assert_public_url(url)
        async with self.slots:
            try:
                # The socket/retry bounds apply inside the thread too; cancelling the
                # caller must not release the slot while extraction is still running.
                task = asyncio.create_task(asyncio.to_thread(self._extract, url))
                try:
                    rows = await asyncio.shield(task)
                except asyncio.CancelledError:
                    await task
                    raise
                safe = []
                for row in rows:
                    await assert_public_url(row.mp3_url)
                    safe.append(row)
                return safe
            except Exception:
                return []

    async def _repository(self, query: str) -> list[Row]:
        url = endpoint("PUBLIC_AUDIO_SEARCH")
        await assert_public_url(url)
        # Quote as a phrase; no query-language operators from user input.
        phrase = re.sub(r'[^\w\s\'’ʻ-]', ' ', query)[:120]
        response = await self.client.get(url, params={
            "q": f'mediatype:audio AND (title:("{phrase}") OR creator:("{phrase}"))',
            "output": "json", "rows": 3, "fl[]": "identifier",
        })
        response.raise_for_status()
        docs = response.json().get("response", {}).get("docs", [])
        paths = [endpoint("PUBLIC_AUDIO_ITEM").format(id=quote(str(d["identifier"]), safe="")) for d in docs[:3] if d.get("identifier")]
        groups = await asyncio.gather(*(self._item(path) for path in paths), return_exceptions=True)
        return [row for group in groups if isinstance(group, list) for row in group]

    async def _index(self, template: str, query: str) -> list[Row]:
        url = template.replace("{query}", quote(query, safe=""))
        await assert_public_url(url)
        async with self.client.stream("GET", url) as response:
            response.raise_for_status()
            chunks = bytearray()
            async for chunk in response.aiter_bytes():
                chunks.extend(chunk)
                if len(chunks) > 1_000_000:
                    break
        listing = parse_listing(chunks.decode("utf-8", errors="replace"), url)
        rows = []
        for row in listing.rows[:20]:
            await assert_public_url(row.mp3_url)
            rows.append(dataclasses.replace(row, key="index:" + url.split("?", 1)[0] + ":" + row.key))
        return rows

    async def search(self, query: str) -> list[Row]:
        async def build():
            variants = query_variants(query)
            templates = [v.strip() for v in os.environ.get("PUBLIC_MP3_INDEXES", "").split(",") if "{query}" in v][:2]
            jobs = [self._repository(v) for v in variants[:2]]
            jobs.extend(self._index(t, variants[0]) for t in templates)
            groups = await asyncio.gather(*jobs, return_exceptions=True)
            def score(row):
                return max(similarity(variant, row.artist + " " + row.title) for variant in variants)
            best = {}
            for group in groups:
                if isinstance(group, list):
                    for row in group:
                        if score(row) >= 0.12:
                            best[row.key] = row
            return sorted(best.values(), key=score, reverse=True)[:40]
        return await self.cache.through(query_variants(query)[0].casefold(), build)
