"""The primary source: a scraped listing site that serves direct audio files.

Why it leads: it carries regional catalogue the discovery API barely indexes, and
every row links straight to an MP3, so playback needs no transcoding.

What this class adds on top of ``SourceFetcher`` (transport) and ``parser``
(layout): the search address, result caching with stale-if-error, the layout-drift
canary, audio-address refresh, and the probe the status page runs.

Failure policy: every public method may raise ``SourceUnavailable``. Callers in
``catalog.py`` turn that into a silent fallback; nothing here reaches a client.
"""

from __future__ import annotations

import logging
import time
from typing import AsyncContextManager
from urllib.parse import quote

import httpx

from ...core.cache import SwrCache
from ...core.config import Settings, get_settings
from ...core.endpoints import origin_of
from .directory import DirTrack
from .fetcher import SourceBlocked, SourceFetcher, SourceUnavailable
from .parser import Listing, Row, parse_listing, parse_music_pages
from .text import match_score, norm_key

log = logging.getLogger("auralis.primary")

MAX_ROWS = 60
#: A page this large that yields no rows and names no audio file looks like a
#: redesign, not an empty result.
BIG_EMPTY_PAGE = 15_000
PROBE_QUERY = "music"


def normalise_query(query: str) -> str:
    return " ".join(query.split())


#: Slug → site genre number for ``/?genre=<id>`` listings.
GENRE_IDS: dict[str, int] = {
    "rock": 1,
    "electronic": 5,
    "ambient": 6,
    "jazz": 9,
    "drum-and-bass": 10,
    "techno": 11,
    "rnb": 13,
    "chill": 14,
    "house": 16,
    "hiphop": 3,
}


class PrimarySource:
    def __init__(self, settings: Settings | None = None, fetcher: SourceFetcher | None = None) -> None:
        self.settings = settings or get_settings()
        self.template = self.settings.primary_source_url
        self.origin = origin_of(self.template)
        self.enabled = bool(self.origin) and "{query}" in self.template
        self.fetcher = fetcher or SourceFetcher(
            self.origin or "http://localhost",
            proxies=self.settings.primary_proxies,
            timeout=self.settings.primary_timeout_seconds,
            min_interval=self.settings.primary_min_interval_ms / 1000.0,
            concurrency=self.settings.primary_concurrency,
            max_bytes=self.settings.primary_max_html_bytes,
        )
        ttl = self.settings.primary_cache_ttl_seconds
        keep = self.settings.primary_stale_seconds
        self._searches = SwrCache(ttl, stale=ttl, keep_on_error=keep, max_items=600)
        self._pages = SwrCache(ttl * 3, stale=ttl * 3, keep_on_error=keep, max_items=600)
        # layout-drift canary
        self.last_strategy: str | None = None
        self.drift_events = 0
        self.blank_big_pages = 0
        self.last_rows = 0
        self._last_drift_log = 0.0
        self._last_empty_log = 0.0

    # ------------------------------------------------------------------ addresses
    def search_url(self, query: str) -> str:
        """``…/?mp3={query}`` with the query URL-encoded."""
        return self.template.replace("{query}", quote(normalise_query(query), safe=""))

    # ------------------------------------------------------------------ reads
    async def home(self, *, fresh: bool = False) -> list[Row]:
        """Top tracks from the primary catalogue's landing page (``/``)."""
        return await self.page("/", fresh=fresh)

    async def genre_listing(self, slug: str, *, fresh: bool = False) -> list[Row]:
        """Curated genre listing (``/?genre=<id>``) when mapped, else empty."""
        genre_id = GENRE_IDS.get(slug)
        if genre_id is None:
            return []
        return await self.page(f"/?genre={genre_id}", fresh=fresh)

    async def search(self, query: str, *, fresh: bool = False) -> list[Row]:
        query = normalise_query(query)
        if not self.enabled or not query:
            return []
        key = "q:" + query.casefold()
        if fresh:
            rows = await self._load(self.search_url(query), allow_404=False, expect_rows=False)
            self._searches.set(key, rows)
            return rows
        return await self._searches.through(
            key, lambda: self._load(self.search_url(query), allow_404=False, expect_rows=False)
        )

    async def page(self, path: str, *, fresh: bool = False) -> list[Row]:
        """Rows of an internal page: a song page (related list) or an artist page."""
        if not self.enabled or not path:
            return []
        is_listing = path == "/" or path.startswith("/?")
        allow_404 = not is_listing
        key = "p:" + path
        if fresh:
            rows = await self._load(path, allow_404=allow_404, expect_rows=is_listing)
            self._pages.set(key, rows)
            return rows
        return await self._pages.through(
            key, lambda: self._load(path, allow_404=allow_404, expect_rows=is_listing)
        )

    async def _load(self, url_or_path: str, *, allow_404: bool = False, expect_rows: bool = False) -> list[Row]:
        # ``listing`` tells the fetcher that a bare 404 here means "this query has no
        # results". Only the listing path may turn it into an empty list; a song page
        # that is gone is still an ordinary 404.
        page = await self.fetcher.get_html(url_or_path, allow_404=allow_404, listing=not allow_404)
        if page.status in (404, 410):
            if not page.text:
                # An empty 404 from a listing is "no results for this query": the fetcher
                # has already recorded it as such, so it is neither an error nor a reason
                # to open the breaker. A 404 from a song page is just a missing page.
                return []
            listing = parse_listing(page.text, self.origin)
            if listing.rows:
                self._observe(listing, page.text, expect_rows=expect_rows)
                log.info(
                    "primary source returned tracks with non-200 status",
                    extra={"extra_fields": {
                        "status": page.status,
                        "rows": len(listing.rows),
                        "strategy": listing.strategy,
                    }},
                )
                return listing.rows[:MAX_ROWS]
            challenge = "challenge" in page.text.lower() or "captcha" in page.text.lower()
            if not allow_404 and (listing.challenge or challenge or len(page.text) > BIG_EMPTY_PAGE):
                # A real body that contains no track is a fault: a challenge page, an
                # interstitial, or a layout that drifted. That is what the breaker is for.
                # Anything shorter is a "nothing found" page and stays harmless.
                code = f"http_{page.status}"
                self.fetcher.blocked += 1
                self.fetcher.last_error = code
                self.fetcher.breaker.failure()
                log.warning(
                    "primary source returned non-200 with no parseable tracks",
                    extra={"extra_fields": {"status": page.status, "bytes": len(page.text)}},
                )
                raise SourceBlocked(
                    f"Source rejected listing request ({page.status}).",
                    code=code,
                    http_status=page.status,
                    body_bytes=len(page.text),
                )
            # A short 404 body with nothing playable in it is "no results for this query":
            # the breaker is left alone, the search comes back empty, and the probe says
            # ``no_rows`` rather than ``down``. Counted here, since the fetcher only sees
            # the body and cannot tell a "not found" page from an empty one.
            self.fetcher.not_found += 1
            self.fetcher.last_not_found_at = time.time()
            return []
        listing = parse_listing(page.text, self.origin)
        if not listing.rows or listing.drifted:
            # Some listings (e.g. uzmp3.net) expose a stable song page and a
            # download action rather than direct MP3 blocks, even when a footer
            # player embeds a sample .mp3 URL. Prefer structured track-page cards
            # over drifted fallback parsing.
            page_rows = parse_music_pages(page.text, self.origin)
            if page_rows.rows:
                listing = page_rows
        self._observe(listing, page.text, expect_rows=expect_rows)
        return listing.rows[:MAX_ROWS]

    def _observe(self, listing: Listing, html: str, *, expect_rows: bool = False) -> None:
        self.last_strategy = listing.strategy
        self.last_rows = len(listing.rows)
        if listing.drifted:
            self.drift_events += 1
            now = time.monotonic()
            if now - self._last_drift_log > 60:
                self._last_drift_log = now
                log.warning(
                    "source layout drifted; using fallback parsing",
                    extra={"extra_fields": {"strategy": listing.strategy, "rows": len(listing.rows)}},
                )
        elif not listing.rows:
            has_mp3 = ".mp3" in html.lower() or "data-mp3" in html.lower()
            if len(html) > BIG_EMPTY_PAGE and not has_mp3:
                self.blank_big_pages += 1
            if expect_rows or len(html) > BIG_EMPTY_PAGE or has_mp3:
                now = time.monotonic()
                if now - self._last_empty_log > 30:
                    self._last_empty_log = now
                    log.warning(
                        "primary source returned zero parseable tracks",
                        extra={"extra_fields": {
                            "bytes": len(html),
                            "strategy": listing.strategy,
                            "has_mp3": has_mp3,
                            "challenge": listing.challenge,
                        }},
                    )

    # ------------------------------------------------------------------ audio
    def open_audio(self, url: str, start: int = 0) -> AsyncContextManager[httpx.Response]:
        return self.fetcher.open_media(url, start=start)

    async def refresh_audio(self, track: DirTrack) -> str | None:
        """Find a working audio address for a track whose stored one went stale.

        Direct links on these sites carry tokens that expire. The song page (or,
        failing that, a search for the same artist and title) lists the track again
        with a fresh address.
        """
        page_path = track.ref.get("page")
        key = track.ref.get("key")
        candidates: list[Row] = []
        if page_path:
            try:
                candidates = await self.page(page_path, fresh=True)
            except SourceUnavailable as exc:
                log.warning(
                    "primary track page refresh failed",
                    extra={"extra_fields": {"track": track.id, "reason": exc.code}},
                )
                candidates = []
            wanted_song = norm_key(track.artist, track.title)
            for row in candidates:
                if row.page_path == page_path or row.key == key or norm_key(row.artist, row.title) == wanted_song:
                    return row.mp3_url
        try:
            candidates = await self.search(f"{track.artist} {track.title}".strip(), fresh=True)
        except SourceUnavailable as exc:
            log.warning(
                "primary search refresh failed",
                extra={"extra_fields": {"track": track.id, "reason": exc.code}},
            )
            return None
        wanted = norm_key(track.artist, track.title)
        best: tuple[float, Row] | None = None
        for row in candidates:
            if row.key == key or norm_key(row.artist, row.title) == wanted:
                return row.mp3_url
            score = match_score(track.artist, track.title, row.artist, row.title)
            if score >= 0.8 and (best is None or score > best[0]):
                best = (score, row)
        return best[1].mp3_url if best else None

    # ------------------------------------------------------------------ status
    async def probe(self) -> tuple[str, float, str]:
        """``(state, latency_ms, code)`` for the status page. One live request."""
        started = time.perf_counter()
        if not self.enabled:
            return "down", 0.0, "disabled"
        try:
            rows = await self.search(PROBE_QUERY, fresh=True)
        except SourceUnavailable as exc:
            return "down", (time.perf_counter() - started) * 1000, exc.code
        ms = (time.perf_counter() - started) * 1000
        if not rows:
            log.warning(
                "primary source probe returned no tracks",
                extra={"extra_fields": {"ms": round(ms, 1), "layout": self.last_strategy}},
            )
            return "degraded", ms, "no_rows"
        if self.last_strategy != "structured":
            return "degraded", ms, "layout_drift"
        return "ok", ms, ""

    def diagnostics(self) -> dict[str, object]:
        return {
            "enabled": self.enabled,
            "strategy": self.last_strategy,
            "rows": self.last_rows,
            "drift_events": self.drift_events,
            "blank_big_pages": self.blank_big_pages,
            **self.fetcher.snapshot(),
        }

    async def close(self) -> None:
        await self.fetcher.aclose()
