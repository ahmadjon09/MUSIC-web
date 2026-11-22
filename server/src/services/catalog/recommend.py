"""Recommendations: the primary source and discovery, steered by what a listener does.

Inputs (all optional, merged):

* ``seeds`` / ``genres`` / ``exclude``: sent by the browser from its local library,
  exactly as before, so anonymous listeners keep personalised shelves.
* the account's stored history: full listens, skips, likes and search terms,
  ranked by ``AccountService.affinity`` with recency decay.

Candidate generation fans out in parallel, one source per signal:

=================  ======  ==================================================
signal             weight  candidates
=================  ======  ==================================================
seed track         1.00    related tracks (primary song page + discovery)
liked/played artist 0.90   that artist's tracks
search term        0.80    merged search for the term
genre              0.55   genre list (discovery, primary top-up)
=================  ======  ==================================================

A candidate's score is ``weight * 10_000 + engagement`` (so a stronger signal
always outranks a weaker one and engagement orders within a signal, the rule the
shelf has always used), minus a small position decay. Already-heard tracks and
artists the listener keeps skipping are dropped, duplicates collapse on the
normalised artist+title key, and the result is re-ordered so no artist plays more
than twice in a row. A listener with no signal at all gets the chart.

The ranked pool is cached for three minutes per signal set and paged with an
offset cursor, so the list can run to a couple of hundred tracks.
"""

from __future__ import annotations

import asyncio
import logging
import hashlib
from typing import Any, Awaitable

from ...core.cache import SwrCache
from ...core.errors import AppError
from ..accounts import AccountService, Affinity
from ..discovery import decode_cursor, encode_cursor
from .catalog import Catalog, blend, diversify
from .genres import SLUGS, engagement_score, genre_slug_for
from .text import norm_key

log = logging.getLogger("auralis.recommend")

SEED_LIMIT = 6
GENRE_LIMIT = 3
POOL_LIMIT = 200


def _unique(values: list[str], cap: int) -> list[str]:
    out: list[str] = []
    for value in values:
        if value and value not in out:
            out.append(value)
    return out[:cap]


class Recommender:
    def __init__(self, catalog: Catalog, accounts: AccountService | None = None) -> None:
        self.catalog = catalog
        self.accounts = accounts
        self._pools = SwrCache(180, stale=180, keep_on_error=3600, max_items=300)

    async def recommend(
        self,
        *,
        user_id: str | None = None,
        seeds: list[str] | None = None,
        genres: list[str] | None = None,
        exclude: set[str] | None = None,
        limit: int = 24,
        cursor: str | None = None,
    ) -> tuple[list[dict[str, Any]], str | None]:
        affinity = Affinity()
        if user_id and self.accounts is not None:
            try:
                affinity = await self.accounts.affinity(user_id)
            except Exception:  # noqa: BLE001 - taste is an enhancement, never a requirement
                log.exception("affinity lookup failed")
        seed_ids = _unique(list(seeds or []) + affinity.seed_tracks, SEED_LIMIT)
        slugs = _unique(
            [g for g in (genres or []) if g in SLUGS]
            + [slug for slug in (genre_slug_for(label) for label in affinity.genres) if slug],
            GENRE_LIMIT,
        )
        excluded = set(exclude or ()) | affinity.known
        artists = affinity.artists[:3]
        terms = affinity.terms[:2]
        offset = decode_cursor(cursor)

        signature = "|".join([
            user_id or "guest",
            ",".join(seed_ids), ",".join(slugs), ",".join(terms),
            ",".join(a[0] for a in artists), hashlib.sha256("|".join(sorted(excluded)).encode()).hexdigest(), ",".join(sorted(affinity.skipped_artists))[:80],
        ])

        async def build() -> list[dict[str, Any]]:
            return await self._build(seed_ids, slugs, terms, artists, excluded, affinity.skipped_artists)

        pool = await self._pools.through(signature, build)
        page = pool[offset : offset + limit]
        more = offset + limit < len(pool)
        return page, (encode_cursor(offset + limit) if more else None)

    async def _build(
        self,
        seed_ids: list[str],
        slugs: list[str],
        terms: list[str],
        artists: list[tuple[str, str]],
        excluded: set[str],
        skipped_artists: set[str],
    ) -> list[dict[str, Any]]:
        groups: list[tuple[float, Awaitable[list[dict[str, Any]]]]] = []
        for seed in seed_ids:
            groups.append((1.0, self.catalog.related_light(seed, limit=30)))
        for artist_id, name in artists:
            groups.append((0.9, self._artist(artist_id, name)))
        for term in terms:
            groups.append((0.8, self._search(term)))
        for slug in slugs:
            groups.append((0.55, self._genre(slug)))

        results = await asyncio.gather(*(g[1] for g in groups), return_exceptions=True)
        seed_set = set(seed_ids)
        best: dict[str, tuple[float, dict[str, Any]]] = {}
        for (weight, _coro), result in zip(groups, results):
            if isinstance(result, BaseException):
                continue
            for index, track in enumerate(result):
                track_id = str(track.get("id") or "")
                if not track_id or track_id in excluded or track_id in seed_set or not track.get("playable", True):
                    continue
                if str((track.get("artist") or {}).get("id") or "") in skipped_artists:
                    continue
                score = weight * 10_000 + engagement_score(track) - index * 0.05
                key = norm_key(str((track.get("artist") or {}).get("username") or ""), str(track.get("title") or ""))
                seen = best.get(key)
                if seen is None or score > seen[0]:
                    best[key] = (score, track)

        ranked = [track for _score, track in sorted(best.values(), key=lambda pair: pair[0], reverse=True)]
        if ranked:
            return diversify(blend(ranked)[:POOL_LIMIT], max_run=2)
        # A brand-new listener has no signal. The chart beats an empty shelf that
        # looks like a broken page.
        chart, _cursor = await self.catalog.chart(limit=30)
        return [t for t in chart if str(t.get("id")) not in excluded]

    async def _artist(self, artist_id: str, name: str) -> list[dict[str, Any]]:
        try:
            items, _cursor = await self.catalog.artist_tracks(artist_id, limit=20)
        except AppError:
            items = []
        if items or not name:
            return items
        return await self._search(name)

    async def _search(self, term: str) -> list[dict[str, Any]]:
        items, _cursor, _total = await self.catalog.search_tracks(term, limit=20)
        return items

    async def _genre(self, slug: str) -> list[dict[str, Any]]:
        items, _cursor = await self.catalog.genre(slug, limit=24)
        return items
