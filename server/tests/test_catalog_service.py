"""The catalogue facade: merging, silent fallback, depth, recognition, audio routes."""

from __future__ import annotations

import os

import pytest

os.environ.setdefault("SESSION_SECRET", "catalog-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.db import Database  # noqa: E402
from src.core.errors import NotFound, UpstreamError  # noqa: E402
from src.services.catalog import catalog as catalog_module  # noqa: E402
from src.services.catalog.catalog import (  # noqa: E402
    MIN_DEPTH,
    Catalog,
    decode_search_cursor,
    blend,
    diversify,
    encode_search_cursor,
    merge_source_page,
)
from src.services.catalog.directory import DirArtist, TrackDirectory  # noqa: E402
from src.services.catalog.fetcher import SourceUnavailable  # noqa: E402
from src.services.catalog.ids import is_primary_track  # noqa: E402
from src.services.catalog.shape import primary_ids  # noqa: E402
from src.services.discovery import encode_cursor  # noqa: E402

from .fakes import FakeAudioStore, FakeDiscoveryClient, FakePrimary, dtrack, row  # noqa: E402

SETTINGS = Settings(session_secret="catalog-test-secret", search_cache_ttl_seconds=60, related_cache_ttl_seconds=60)


def make_catalog(primary: FakePrimary | None = None, discovery: FakeDiscoveryClient | None = None) -> tuple[Catalog, FakePrimary, FakeDiscoveryClient, TrackDirectory]:
    primary = primary if primary is not None else FakePrimary()
    discovery = discovery or FakeDiscoveryClient()
    directory = TrackDirectory(Database(":memory:"))
    catalog = Catalog(SETTINGS, discovery=discovery, primary=primary, directory=directory)  # type: ignore[arg-type]
    return catalog, primary, discovery, directory


def ids(items: list[dict]) -> list[str]:
    return [t["id"] for t in items]


# --------------------------------------------------------------------------- #
# search: merge, dedupe, order
# --------------------------------------------------------------------------- #
class TestSearchMerge:
    async def test_search_blends_discovery_on_page_one_and_deduplicates(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("rayhon", [row("Rayhon", "Sevgi", 1), row("Rayhon", "Another", 2)])
        discovery.search_data["rayhon"] = [
            dtrack("9001", "RAYHON", "Sevgi (Official Video)"),  # same recording as primary row 1
            dtrack("9002", "Rayhon", "Third"),
            dtrack("9003", "Someone", "Else"),
        ]
        items, cursor, total = await catalog.search_tracks("rayhon", limit=10)
        assert len(items) == 4
        assert any(is_primary_track(track["id"]) for track in items)
        assert any(not is_primary_track(track["id"]) for track in items)
        assert {track["title"] for track in items} == {"Sevgi", "Another", "Third", "Else"}
        assert len(set(ids(items))) == len(items)
        assert cursor is None and total >= 4

    async def test_published_tracks_never_carry_source_addresses(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("q", [row("A", "One", 1)])
        discovery.search_data["q"] = [dtrack("9001", "B", "Two")]
        items, _c, _t = await catalog.search_tracks("q", limit=10)
        blob = repr(items)
        for leak in ("example.test", ".mp3", "m3u8", "/song/"):
            assert leak not in blob
        assert all(t["artwork"]["medium"].startswith("/api/v1/art/") for t in items)
        assert all(t["permalink_url"] == "" and t["waveform_url"] is None for t in items)
        assert all(t["artist"]["avatar_url"].startswith("/api/v1/art/") for t in items)

    async def test_cursor_walks_both_sources_without_repeats(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("many", [row(f"Artist {i}", f"Song {i}", i) for i in range(23)])
        discovery.search_data["many"] = [dtrack(str(7000 + i), f"Other {i}", f"Tune {i}") for i in range(31)]
        seen: list[str] = []
        cursor: str | None = None
        for _ in range(20):
            items, cursor, _total = await catalog.search_tracks("many", limit=10, cursor=cursor)
            seen.extend(ids(items))
            if cursor is None:
                break
        assert cursor is None
        assert len(seen) == len(set(seen)) == 23 + 31

    async def test_duplicate_discovery_upload_does_not_preempt_a_later_primary_page(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("mix", [row("Local", f"Song {i}", i) for i in range(12)])
        discovery.search_data["mix"] = [
            dtrack("9300", "Local", "Song 8"),
            *[dtrack(str(9301 + i), f"Global {i}", f"Track {i}") for i in range(19)],
        ]
        cursor = None
        collected: list[dict] = []
        while True:
            page, cursor, _total = await catalog.search_tracks("mix", limit=5, cursor=cursor)
            collected.extend(page)
            if cursor is None:
                break

        assert len(collected) == len(set(ids(collected))) == 31
        assert sum(track["title"] == "Song 8" for track in collected) == 1
        assert any(is_primary_track(track["id"]) and track["title"] == "Song 8" for track in collected)

    async def test_an_exact_match_from_the_second_source_leads_the_page(self) -> None:
        # The local listing answers loosely (its titles only share one word with the
        # query); the discovery catalogue has the record itself. The page must open
        # with that record instead of filling its first rows from the looser source.
        catalog, primary, discovery, _ = make_catalog()
        primary.set("abba dancing queen", [
            row("Rayhon", "Dancing in the Dark", 1),
            row("Lola", "Queen of the Night", 2),
            row("Sherali", "Dancing All Night", 3),
        ])
        discovery.search_data["abba dancing queen"] = [
            dtrack("9101", "Someone Else", "Unrelated Song"),
            dtrack("9102", "ABBA", "Dancing Queen"),
        ]

        items, _cursor, _total = await catalog.search_tracks("abba dancing queen", limit=10)

        assert items[0]["title"] == "Dancing Queen"
        assert items[0]["artist"]["username"] == "ABBA"
        # Whatever answers the words comes first; a track that answers none of them
        # may still fill the page, but never above a match.
        assert "Unrelated Song" not in {track["title"] for track in items[:4]}
        assert len(set(ids(items))) == len(items)

    async def test_ranked_merge_reports_where_each_source_stopped(self) -> None:
        primary = [{"id": "p1", "title": "Other", "artist": {"username": "A"}}]
        discovery = [
            {"id": "9001", "title": "Nothing Alike", "artist": {"username": "B"}},
            {"id": "9002", "title": "Exact Title", "artist": {"username": "C"}},
        ]
        items, p_used, d_used = merge_source_page(primary, discovery, 1, query="exact title")

        assert [track["id"] for track in items] == ["9002"]
        assert p_used == 0 and d_used == 2

    async def test_without_a_query_the_first_source_still_leads(self) -> None:
        primary = [{"id": "p1", "title": "One", "artist": {"username": "A"}}]
        discovery = [{"id": "9001", "title": "Two", "artist": {"username": "B"}}]
        items, p_used, d_used = merge_source_page(primary, discovery, 10)

        assert [track["id"] for track in items] == ["p1", "9001"]
        assert p_used == 1 and d_used == 1

    def test_cursor_round_trip_and_legacy_offsets(self) -> None:
        assert decode_search_cursor(encode_search_cursor(5, 12)) == (5, 12)
        assert decode_search_cursor(None) == (0, 0)
        assert decode_search_cursor("!!!not-a-cursor") == (0, 0)
        primary_offset, discovery_offset = decode_search_cursor(encode_cursor(48))  # a plain offset
        assert discovery_offset == 48 and primary_offset >= 10**6  # skips the primary source


# --------------------------------------------------------------------------- #
# genres
# --------------------------------------------------------------------------- #
class TestGenreMerge:
    async def test_non_uzbek_genres_do_not_get_unfiltered_regional_search_results(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("pop music", [row("Local singer", "Local pop", 1)])
        discovery.search_data["pop music"] = [dtrack("9101", "Global artist", "Pop song")]

        items, _cursor = await catalog.genre("pop", limit=10)

        assert ids(items) == ["9101"]
        assert primary.searches == []

    async def test_uzbek_genre_pages_blend_both_sources_and_keep_paging(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("uzbek music", [row("Local singer", f"Local {i}", i) for i in range(12)])
        discovery.search_data["uzbek music"] = [dtrack(str(9200 + i), f"Global {i}", f"Song {i}") for i in range(13)]
        cursor = None
        collected: list[dict] = []
        while True:
            page, cursor = await catalog.genre("uzbek", limit=6, cursor=cursor)
            collected.extend(page)
            if cursor is None:
                break

        assert len(collected) == 25
        assert any(is_primary_track(track["id"]) for track in collected)
        assert any(not is_primary_track(track["id"]) for track in collected)
        assert len(set(ids(collected))) == len(collected)


# --------------------------------------------------------------------------- #
# primary artists
# --------------------------------------------------------------------------- #
class TestPrimaryArtists:
    async def test_artist_page_keeps_only_that_artist_and_repairs_missing_card_labels(self) -> None:
        catalog, primary, _discovery, directory = make_catalog()
        first = row("Xamdam Sobirov", "Peshta", 1)
        artist_id = primary_ids(first)[1]
        page_path = "/artist/xamdam-sobirov"
        await directory.put(artists=[DirArtist(
            id=artist_id, source="p", name="Xamdam Sobirov", ref={"page": page_path}
        )])
        primary.pages[page_path] = [
            row("Unknown artist", "Raqse", 2),
            row("Another artist", "Unrelated", 3),
        ]

        tracks, cursor = await catalog.artist_tracks(artist_id, limit=20)

        assert cursor is None
        assert [track["title"] for track in tracks] == ["Raqse", "Unrelated"]
        assert {track["artist"]["username"] for track in tracks} == {"Xamdam Sobirov"}

    async def test_artist_search_fallback_does_not_leak_other_performers(self) -> None:
        catalog, primary, _discovery, directory = make_catalog()
        own = row("Xamdam Sobirov", "Peshta", 1)
        artist_id = primary_ids(own)[1]
        await directory.put(artists=[DirArtist(
            id=artist_id, source="p", name="Xamdam Sobirov", ref={"page": None}
        )])
        primary.set("xamdam sobirov", [own, row("Another artist", "Other", 2)])

        tracks, _cursor = await catalog.artist_tracks(artist_id, limit=20)

        assert [track["title"] for track in tracks] == ["Peshta"]


# --------------------------------------------------------------------------- #
# silent fallback
# --------------------------------------------------------------------------- #
class TestSilentFallback:
    @pytest.mark.parametrize("error", [SourceUnavailable("down"), UpstreamError("x"), TimeoutError()])
    async def test_search_falls_back_to_discovery_when_the_primary_fails(self, error: Exception) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.error = error
        discovery.search_data["q"] = [dtrack("9001", "B", "Two"), dtrack("9002", "C", "Three")]
        items, _c, _t = await catalog.search_tracks("q", limit=10)
        assert ids(items) == ["9001", "9002"]

    async def test_a_slow_primary_does_not_hold_the_page_hostage(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(catalog_module, "PRIMARY_BUDGET", 0.05)
        catalog, primary, discovery, _ = make_catalog()
        primary.delay = 0.5
        primary.set("q", [row("A", "Slow", 1)])
        discovery.search_data["q"] = [dtrack("9001", "B", "Fast")]
        items, _c, _t = await catalog.search_tracks("q", limit=10)
        assert ids(items) == ["9001"]

    async def test_every_source_down_is_an_empty_page_not_an_error(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.error = SourceUnavailable("down")
        discovery.error = UpstreamError("down")
        assert await catalog.search_tracks("q", limit=10) == ([], None, 0)
        assert (await catalog.search_artists("q"))[0] == []
        assert (await catalog.search_playlists("q"))[0] == []
        items, cursor = await catalog.chart(limit=10)
        assert items == [] and cursor is None

    async def test_charts_fall_back_to_the_primary_source(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        discovery.error = UpstreamError("down")
        primary.set("top hits", [row("Hit", "Parade", n) for n in range(5)])
        items, _cursor = await catalog.chart(limit=10)
        assert len(items) == 5 and all(is_primary_track(t["id"]) for t in items)

    async def test_unknown_track_is_a_clean_not_found(self) -> None:
        catalog, *_ = make_catalog()
        with pytest.raises(NotFound):
            await catalog.get_track("p0123456789abcdef")


# --------------------------------------------------------------------------- #
# depth: related and playlists
# --------------------------------------------------------------------------- #
def seeded_related() -> tuple[Catalog, FakePrimary, FakeDiscoveryClient]:
    catalog, primary, discovery, _ = make_catalog()
    discovery.tracks["100"] = dtrack("100", "Seed Artist", "Seed Song", artist_id="55")
    discovery.related_data["100"] = [dtrack(str(2000 + i), f"Rel {i % 17}", f"Rel Song {i}") for i in range(150)]
    discovery.artist_data["55"] = [dtrack(str(3000 + i), "Seed Artist", f"Own Song {i}", artist_id="55") for i in range(30)]
    discovery.search_data["seed artist"] = [dtrack(str(4000 + i), f"Search {i}", f"Found {i}") for i in range(30)]
    primary.set("seed artist", [row("Seed Artist", f"Primary Song {i}", i) for i in range(12)])
    return catalog, primary, discovery


class TestRelatedDepth:
    async def test_related_is_deep_and_pageable_until_the_pool_is_spent(self) -> None:
        catalog, *_ = seeded_related()
        collected: list[dict] = []
        cursor: str | None = None
        pages = 0
        while True:
            items, cursor = await catalog.related("100", limit=24, cursor=cursor)
            collected.extend(items)
            pages += 1
            if cursor is None or pages > 40:
                break
        assert cursor is None
        assert len(collected) >= 150  # far deeper than a single 12-track list
        assert len(set(ids(collected))) == len(collected)
        assert "100" not in ids(collected)  # never suggests the seed itself
        assert all(t["playable"] for t in collected)

    async def test_related_mixes_sources_and_keeps_artists_varied(self) -> None:
        catalog, *_ = seeded_related()
        items, _cursor = await catalog.related("100", limit=50)
        assert any(is_primary_track(t["id"]) for t in items)
        assert any(not is_primary_track(t["id"]) for t in items)
        run = 1
        for previous, current in zip(items, items[1:]):
            same = previous["artist"]["id"] == current["artist"]["id"]
            run = run + 1 if same else 1
            assert run <= 3

    async def test_related_survives_one_source_failing(self) -> None:
        catalog, primary, _discovery = seeded_related()
        primary.error = SourceUnavailable("down")
        items, _cursor = await catalog.related("100", limit=30)
        assert len(items) == 30

    async def test_related_for_a_primary_track_bridges_to_discovery(self) -> None:
        catalog, primary, discovery, directory = make_catalog()
        primary.set("seed artist seed song", [row("Seed Artist", "Seed Song", 1)])
        discovery.search_data["seed artist seed song"] = [dtrack("100", "Seed Artist", "Seed Song")]
        discovery.related_data["100"] = [dtrack(str(2000 + i), f"Rel {i}", f"Rel Song {i}") for i in range(40)]
        found, _c, _t = await catalog.search_tracks("seed artist seed song", limit=5)
        primary_id = next(t["id"] for t in found if is_primary_track(t["id"]))
        items, cursor = await catalog.related(primary_id, limit=30)
        assert len(items) == 30 and cursor is not None
        assert primary_id not in ids(items)

    async def test_playlist_related_never_repeats_playlist_members(self) -> None:
        catalog, _primary, discovery = seeded_related()
        discovery.tracks["101"] = dtrack("101", "Second Artist", "Second Song", artist_id="56")
        discovery.related_data["101"] = [dtrack(str(5000 + i), f"Other {i}", f"Other Song {i}") for i in range(60)]
        discovery.playlists["77"] = {
            "id": "77", "title": "Mine", "artist": {"id": "9", "username": "Curator", "permalink": "c", "avatar_url": None, "verified": False},
            "artwork": "https://img.example.test/p-t500x500.jpg", "track_count": 2, "duration_ms": 1, "created_at": None,
            "description": "", "genre": None, "likes_count": 0, "reposts_count": 0, "is_album": False, "permalink_url": "",
            "tracks": [discovery.tracks["100"], discovery.tracks["101"]],
        }
        collected: list[dict] = []
        cursor: str | None = None
        for _ in range(30):
            items, cursor = await catalog.playlist_related("77", limit=24, cursor=cursor)
            collected.extend(items)
            if cursor is None:
                break
        assert len(collected) > 100
        assert not {"100", "101"} & set(ids(collected))
        assert len(set(ids(collected))) == len(collected)

    async def _everything(self, catalog: Catalog, track_id: str) -> list[dict]:
        collected: list[dict] = []
        cursor: str | None = None
        for _ in range(20):
            items, cursor = await catalog.related(track_id, limit=24, cursor=cursor)
            collected.extend(items)
            if cursor is None:
                break
        return collected

    async def test_a_thin_pool_is_topped_up_from_the_genre_and_then_the_chart(self) -> None:
        catalog, _primary, discovery, _ = make_catalog()
        discovery.tracks["100"] = dtrack("100", "Seed Artist", "Seed Song", genre="Electronic")
        discovery.related_data["100"] = [dtrack(str(2000 + i), f"Rel {i}", f"Rel Song {i}") for i in range(5)]
        discovery.search_data["electronic music"] = [dtrack(str(3000 + i), f"Gen {i}", f"Genre Song {i}") for i in range(20)]
        discovery.chart = [dtrack(str(4000 + i), f"Chart {i}", f"Chart Song {i}") for i in range(80)]

        pool = await self._everything(catalog, "100")
        found = ids(pool)
        assert len(pool) >= MIN_DEPTH
        assert len(set(found)) == len(found) and "100" not in found
        # the real related tracks lead, then the genre, then the chart: three blocks, in that order
        where = lambda prefix: [found.index(i) for i in found if i.startswith(prefix)]  # noqa: E731
        assert sorted(where("2")) == list(range(5))
        assert max(where("2")) < min(where("3")) and max(where("3")) < min(where("4"))
        assert len(where("3")) == 20  # the whole genre page was taken before the chart was touched

    async def test_a_primary_track_with_no_twin_in_discovery_still_gets_a_deep_list(self) -> None:
        # What the demo exposed: an artist with six songs and no counterpart elsewhere used to
        # have a "related" list of six, and the page had nothing to load as you scrolled.
        catalog, primary, discovery, _ = make_catalog()
        primary.set("seed artist", [row("Seed Artist", f"Own Song {i}", i) for i in range(6)])
        discovery.chart = [dtrack(str(4000 + i), f"Chart {i}", f"Chart Song {i}") for i in range(80)]
        listed, _c, _t = await catalog.search_tracks("seed artist", limit=10)
        seed = next(t for t in listed if is_primary_track(t["id"]))

        pool = await self._everything(catalog, seed["id"])
        assert len(pool) >= MIN_DEPTH
        assert seed["id"] not in ids(pool)
        own = [i for i, t in enumerate(pool) if is_primary_track(t["id"])]
        assert len(own) == 5 and max(own) < 10, "the artist's own tracks lead the list"
        run = 1
        for previous, current in zip(pool, pool[1:]):  # and the usual variety rule still holds
            run = run + 1 if previous["artist"]["id"] == current["artist"]["id"] else 1
            assert run <= 3
        assert len(set(ids(pool))) == len(pool)

    async def test_a_deep_pool_is_not_padded_and_costs_no_extra_calls(self) -> None:
        catalog, _primary, discovery = seeded_related()
        pool = await self._everything(catalog, "100")
        assert len(pool) >= 150
        assert not any(kind == "chart" for kind, _args in discovery.calls)

    async def test_a_top_up_that_fails_leaves_the_real_list_as_it_was(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("seed artist", [row("Seed Artist", f"Own Song {i}", i) for i in range(6)])
        listed, _c, _t = await catalog.search_tracks("seed artist", limit=10)
        seed = next(t for t in listed if is_primary_track(t["id"]))
        discovery.error = SourceUnavailable("down")  # the chart and the genre pages cannot be read
        pool = await self._everything(catalog, seed["id"])
        assert len(pool) == 5 and all(is_primary_track(t["id"]) for t in pool)

    async def test_playlist_related_is_topped_up_too(self) -> None:
        catalog, _primary, discovery, _ = make_catalog()
        discovery.tracks["101"] = dtrack("101", "Second Artist", "Second Song", artist_id="56", genre="Jazz")
        discovery.related_data["101"] = [dtrack(str(5000 + i), f"Other {i}", f"Other Song {i}") for i in range(3)]
        discovery.search_data["jazz"] = [dtrack(str(6000 + i), f"Jazz {i}", f"Jazz Song {i}") for i in range(15)]
        discovery.chart = [dtrack(str(7000 + i), f"Chart {i}", f"Chart Song {i}") for i in range(80)]
        discovery.playlists["78"] = {
            "id": "78", "title": "Evening", "artist": {"id": "9", "username": "Curator", "permalink": "c", "avatar_url": None, "verified": False},
            "artwork": None, "track_count": 1, "duration_ms": 1, "created_at": None, "description": "", "genre": None,
            "likes_count": 0, "reposts_count": 0, "is_album": False, "permalink_url": "", "tracks": [discovery.tracks["101"]],
        }
        collected: list[dict] = []
        cursor: str | None = None
        for _ in range(20):
            items, cursor = await catalog.playlist_related("78", limit=24, cursor=cursor)
            collected.extend(items)
            if cursor is None:
                break
        found = ids(collected)
        assert len(collected) >= MIN_DEPTH
        assert "101" not in found and len(set(found)) == len(found)
        assert found[:3] and all(i.startswith("5") for i in found[:3])  # the playlist's own neighbours lead
        assert min(found.index(i) for i in found if i.startswith("6")) < min(found.index(i) for i in found if i.startswith("7"))

    async def test_playlist_cover_goes_through_our_proxy(self) -> None:
        catalog, _primary, discovery, _ = make_catalog()
        discovery.tracks["100"] = dtrack("100", "A", "B")
        discovery.playlists["77"] = {
            "id": "77", "title": "Mine", "artist": {"id": "9", "username": "C", "permalink": "c", "avatar_url": "https://img.example.test/u.jpg", "verified": False},
            "artwork": "https://img.example.test/p-t500x500.jpg", "track_count": 1, "duration_ms": 1, "created_at": None,
            "description": "", "genre": None, "likes_count": 0, "reposts_count": 0, "is_album": False,
            "permalink_url": "https://catalogue.example.test/p", "tracks": [discovery.tracks["100"]],
        }
        playlist = await catalog.get_playlist("77")
        assert playlist["artwork"].startswith("/api/v1/art/u/")
        assert playlist["artist"]["avatar_url"].startswith("/api/v1/art/artist/")
        assert playlist["permalink_url"] == ""
        assert "example.test" not in repr(playlist)

    def test_blend_pulls_the_primary_source_forward_without_reordering_either(self) -> None:
        discovery = [{"id": str(100 + i), "artist": {"id": str(i)}} for i in range(40)]
        primary = [{"id": f"p{i:016x}", "artist": {"id": f"q{i}"}} for i in range(8)]
        ranked = discovery[:30] + primary + discovery[30:]  # primary ranked far down
        mixed = blend(ranked, share=0.3)
        assert sorted(t["id"] for t in mixed) == sorted(t["id"] for t in ranked)
        assert [t["id"] for t in mixed if is_primary_track(t["id"])] == [t["id"] for t in primary]
        assert [t["id"] for t in mixed if not is_primary_track(t["id"])] == [t["id"] for t in discovery]
        window = mixed[:30]
        assert sum(is_primary_track(t["id"]) for t in window) >= int(0.3 * 30) - 1
        # a single-source list is returned untouched
        assert blend(discovery) == discovery and blend(primary) == primary
        assert blend([]) == []

    def test_diversify_limits_runs(self) -> None:
        items = [{"id": str(i), "artist": {"id": "same" if i < 8 else str(i)}} for i in range(12)]
        spread = diversify(items, max_run=2)
        assert sorted(t["id"] for t in spread) == sorted(t["id"] for t in items)
        run = 1
        for a, b in zip(spread, spread[1:]):
            run = run + 1 if a["artist"]["id"] == b["artist"]["id"] else 1
            assert run <= 2


# --------------------------------------------------------------------------- #
# recognition: the primary match plus at least five more
# --------------------------------------------------------------------------- #
class TestRecognitionMatches:
    async def test_primary_match_plus_at_least_five_relevant_results(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.set("rayhon sevgi", [row("Rayhon", "Sevgi", 1)])
        primary.set("rayhon", [row("Rayhon", f"Other {i}", 10 + i) for i in range(8)])
        discovery.search_data["rayhon sevgi"] = [dtrack("9001", "Rayhon", "Sevgi (Live)", likes=500)]
        top, rest = await catalog.recognition_matches("Rayhon", "Sevgi", want=5)
        assert top is not None and top["title"] == "Sevgi"
        assert len(rest) >= 5
        assert top["id"] not in ids(rest)
        assert len(set(ids(rest))) == len(rest)

    async def test_sparse_sources_still_fill_the_list_from_related_and_charts(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.error = SourceUnavailable("down")
        discovery.search_data["x song"] = [dtrack("9001", "X", "Song")]
        discovery.related_data["9001"] = [dtrack(str(2000 + i), f"R{i}", f"Related {i}") for i in range(3)]
        discovery.tracks["9001"] = dtrack("9001", "X", "Song")
        discovery.chart = [dtrack(str(6000 + i), f"C{i}", f"Chart {i}") for i in range(10)]
        top, rest = await catalog.recognition_matches("X", "Song", want=5)
        assert top is not None and top["id"] == "9001"
        assert len(rest) >= 5

    async def test_nothing_found_is_not_an_error(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.error = SourceUnavailable("down")
        discovery.error = UpstreamError("down")
        assert await catalog.recognition_matches("Nobody", "Nothing") == (None, [])


# --------------------------------------------------------------------------- #
# audio routes
# --------------------------------------------------------------------------- #
class TestEnsureAudio:
    async def _primary_track(self, catalog: Catalog, primary: FakePrimary) -> str:
        primary.set("a b", [row("A", "B", 1)])
        items, _c, _t = await catalog.search_tracks("a b", limit=5)
        return items[0]["id"]

    async def test_primary_tracks_download_directly(self) -> None:
        catalog, primary, _discovery, _ = make_catalog()
        audio = FakeAudioStore()
        track_id = await self._primary_track(catalog, primary)
        await catalog.ensure_audio(audio, track_id)  # type: ignore[arg-type]
        assert audio.direct == [track_id] and audio.hls == []

    async def test_expired_audio_address_is_refreshed_once(self) -> None:
        catalog, primary, _discovery, _ = make_catalog()
        audio = FakeAudioStore()
        track_id = await self._primary_track(catalog, primary)
        primary.refreshed = "https://media.example.test/fresh.mp3"
        calls = {"n": 0}
        original = audio.ensure_direct

        async def flaky(track: str, opener, duration: int = 0):
            calls["n"] += 1
            if calls["n"] == 1:
                raise UpstreamError("gone")
            return await original(track, opener, duration)

        audio.ensure_direct = flaky  # type: ignore[assignment]
        await catalog.ensure_audio(audio, track_id)  # type: ignore[arg-type]
        assert calls["n"] == 2
        stored = await catalog.directory.track(track_id)
        assert stored is not None and stored.ref["mp3"].endswith("fresh.mp3")

    async def test_dead_primary_audio_silently_switches_to_the_alternate_source(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        audio = FakeAudioStore()
        track_id = await self._primary_track(catalog, primary)
        audio.fail_direct.add(track_id)
        discovery.search_data["a b"] = [dtrack("9001", "A", "B")]
        await catalog.ensure_audio(audio, track_id)  # type: ignore[arg-type]
        assert audio.hls and audio.hls[0][0] == track_id  # cached under the track's own id

    async def test_the_stored_primary_address_downloads_end_to_end(self, tmp_path: Any) -> None:
        """The opener must hand the primary's own address to ``open_audio``.

        The browser suite's autoplay test walks this path (search -> resolve ->
        stream on a primary track). When the opener started routing only the
        primary's own origin into ``open_audio``, the fake address went to the
        network instead, failed, and every primary track answered 502 while
        discovery tracks kept playing — a demo where half the catalogue is
        silent. The fake now declares that origin, and this pins the chain:
        stored address -> open_audio -> real bytes in the cache.
        """
        from src.core.config import Settings
        from src.services.audio import AudioCache

        catalog, primary, _discovery, _ = make_catalog()
        primary.set("a b", [row("A", "B", 1)])
        items, _c, _t = await catalog.search_tracks("a b", limit=5)
        audio = AudioCache(Settings(session_secret="direct-test-secret", audio_cache_dir=str(tmp_path / "audio")))
        entry = await catalog.ensure_audio(audio, items[0]["id"])  # type: ignore[arg-type]
        assert entry.state == "ready"
        assert entry.total_bytes > 2048

    async def test_no_route_left_is_a_clean_upstream_error(self) -> None:
        catalog, primary, _discovery, _ = make_catalog()
        audio = FakeAudioStore()
        track_id = await self._primary_track(catalog, primary)
        audio.fail_direct.add(track_id)
        with pytest.raises(UpstreamError):
            await catalog.ensure_audio(audio, track_id)  # type: ignore[arg-type]

    async def test_discovery_tracks_use_the_remux_route(self) -> None:
        catalog, _primary, discovery, _ = make_catalog()
        audio = FakeAudioStore()
        discovery.tracks["9001"] = dtrack("9001", "A", "B")
        await catalog.ensure_audio(audio, "9001")  # type: ignore[arg-type]
        assert audio.hls[0][0] == "9001" and audio.direct == []

    async def test_primary_failure_records_source_header_and_logs_warning(self, caplog: pytest.LogCaptureFixture) -> None:
        import logging
        from src.services.catalog.fetcher import SourceBlocked

        catalog, primary, discovery, _ = make_catalog()
        blocked = SourceBlocked("blocked")
        blocked.code = "geo_blocked"
        primary.error = blocked
        discovery.search_data["aurora"] = [dtrack("9001", "Aurora", "Runaway")]

        with caplog.at_level(logging.WARNING):
            items, _c, _t = await catalog.search_tracks("aurora", limit=10)
        assert [t["id"] for t in items] == ["9001"]
        assert catalog.source_header() == "primary=geo_blocked;discovery=ok"
        assert any("primary catalogue unavailable" in rec.message for rec in caplog.records)

    async def test_chart_blends_primary_home_listing_with_discovery(self) -> None:
        catalog, primary, discovery, _ = make_catalog()
        primary.pages["/"] = [row("Rayhon", "Sevgi", 1), row("Lola", "Yomg'ir", 2)]
        discovery.chart = [dtrack("9001", "D1", "Track 1"), dtrack("9002", "D2", "Track 2")]
        items, _cursor = await catalog.chart(limit=10)
        assert any(is_primary_track(t["id"]) for t in items)
        assert any(not is_primary_track(t["id"]) for t in items)

