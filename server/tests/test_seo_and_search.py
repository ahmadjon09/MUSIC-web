"""Tests for search relevance ranking, branded auto-generated OG cards, crawler unblocking & Cloudflare Tunnel."""

from __future__ import annotations

import io
import os

from PIL import Image

os.environ.setdefault("SESSION_SECRET", "seo-search-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.db import Database  # noqa: E402
from src.core.tunnel import CloudflareTunnelKeeper, resolve_binary_name  # noqa: E402
from src.services.catalog.catalog import Catalog  # noqa: E402
from src.services.catalog.directory import TrackDirectory  # noqa: E402
from src.services.catalog.text import query_relevance_score, rank_tracks_for_query  # noqa: E402

from .conftest import PNG, Stack  # noqa: E402
from .fakes import FakeDiscoveryClient, FakePrimary, dtrack, row  # noqa: E402


class TestSearchRelevanceAndFiltering:
    def test_exact_title_and_artist_matches_outrank_partial_and_unrelated_noise(self) -> None:
        items = [
            dtrack("101", "Random Uploader", "Summer Mix 2025", likes=9999),
            dtrack("102", "Another Channel", "Top Hits Compilation", likes=8888),
            dtrack("103", "Rayhon", "Boshqa Qo'shiq", likes=50),
            dtrack("104", "Someone Else", "Sevgi haqida", likes=120),
            dtrack("105", "Rayhon", "Sevgi", likes=20),
        ]
        ranked = rank_tracks_for_query("Rayhon Sevgi", items)
        assert ranked[0]["id"] == "105"  # exact artist + exact title wins despite lower likes
        assert {ranked[1]["id"], ranked[2]["id"]} == {"103", "104"}
        # Unrelated items sit at the very bottom
        assert {ranked[-1]["id"], ranked[-2]["id"]} == {"101", "102"}

    def test_filters_out_completely_irrelevant_tracks_when_plenty_of_real_matches_exist(self) -> None:
        noise = [dtrack(str(800 + i), f"Unrelated Artist {i}", f"Random Beat {i}", likes=5000) for i in range(10)]
        real = [
            dtrack("1", "Xamdam Sobirov", "Maktabimda", likes=100),
            dtrack("2", "Xamdam Sobirov", "Maktabimda (Acoustic)", likes=40),
            dtrack("3", "Xamdam Sobirov", "Tentakcham", likes=200),
            dtrack("4", "Xamdam Sobirov", "Janze", likes=150),
            dtrack("5", "Xamdam Sobirov", "Qora ko'z", likes=130),
            dtrack("6", "DJ Cover", "Maktabimda Remix", likes=90),
        ]
        ranked = rank_tracks_for_query("Xamdam Sobirov Maktabimda", noise + real)
        ranked_ids = [t["id"] for t in ranked]
        assert ranked_ids[0] == "1"
        assert ranked_ids[1] == "2"
        # None of the 10 unrelated tracks pollute the results
        assert not (set(ranked_ids) & {t["id"] for t in noise})

    def test_cyrillic_and_uzbek_apostrophe_queries_match_latin_titles(self) -> None:
        score_cyr, matched_cyr = query_relevance_score("Шохрух Ўзбегим", "Shoxrux", "O‘zbegim")
        assert matched_cyr is True
        assert score_cyr >= 100.0

        score_apos, matched_apos = query_relevance_score("ogabek sobirov", "Og'abek Sobirov", "Yor-yor")
        assert matched_apos is True
        assert score_apos >= 60.0

    async def test_catalog_search_surfaces_exact_song_above_noisy_primary_rows(self) -> None:
        primary = FakePrimary()
        discovery = FakeDiscoveryClient()
        directory = TrackDirectory(Database(":memory:"))
        catalog = Catalog(
            Settings(session_secret="s"),
            discovery=discovery,  # type: ignore[arg-type]
            primary=primary,
            directory=directory,
        )
        primary.set(
            "sherali karvon",
            [
                row("Random DJ", "Club Party", 1),
                row("Unrelated Singer", "Other Tune", 2),
                row("Sherali Jo'rayev", "Ozbegim", 3),
                row("Sherali Jo'rayev", "Birinchi muhabbatim", 4),
                row("Sherali Jo'rayev", "Gulbadan", 5),
                row("Sherali Jo'rayev", "Karvon ko'rdim", 6),
                row("Sherali Jo'rayev", "Karvon", 7),
            ],
        )
        items, _cursor, _total = await catalog.search_tracks("sherali karvon", limit=10)
        assert items[0]["title"] == "Karvon"
        assert items[1]["title"] == "Karvon ko'rdim"
        titles = {t["title"] for t in items}
        assert "Club Party" not in titles
        assert "Other Tune" not in titles


class TestBrandedOgImagesAndBotUnblocking:
    def test_og_png_auto_generates_1200x630_card_for_track_artist_genre_and_site(self, stack: Stack) -> None:
        stack.primary.set("rayhon sevgi", [row("Rayhon", "Sevgi", 1)])
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        track_id = found[0]["id"]

        for url in (
            f"/api/v1/og.png?kind=track&id={track_id}",
            "/api/v1/og.png?kind=genre&id=uzbek",
            "/api/v1/og.png?kind=page&id=charts",
            "/api/v1/og.png?kind=site",
        ):
            # Crawlers send NO Origin/Referer/Session headers
            resp = stack.client.get(url, headers={"User-Agent": "TelegramBot (like TwitterBot)"})
            assert resp.status_code == 200, url
            assert resp.headers["content-type"] == "image/png"
            assert resp.headers.get("access-control-allow-origin") == "*"
            assert "public" in resp.headers.get("cache-control", "")
            with Image.open(io.BytesIO(resp.content)) as img:
                assert img.size == (1200, 630)

    def test_share_endpoint_serves_rich_og_tags_and_json_ld_without_workers(self, stack: Stack) -> None:
        stack.primary.set("rayhon sevgi", [row("Rayhon", "Sevgi", 1)])
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        track_id = found[0]["id"]

        resp = stack.client.get(
            f"/api/v1/share/track/{track_id}",
            headers={"User-Agent": "TelegramBot (like TwitterBot)", "Host": "base.vebox.uz", "X-Forwarded-Proto": "https"},
        )
        assert resp.status_code == 200
        body = resp.text
        assert "Sevgi — Rayhon" in body
        assert f"https://base.vebox.uz/api/v1/og.png?kind=track&amp;id={track_id}" in body
        assert '"@type": "MusicRecording"' in body or '"@type":"MusicRecording"' in body
        assert 'property="og:image:width" content="1200"' in body
        assert 'name="twitter:card" content="summary_large_image"' in body

    def test_artwork_endpoints_do_not_block_social_or_search_bots(self, stack: Stack) -> None:
        stack.primary.set("rayhon sevgi", [row("Rayhon", "Sevgi", 1)])
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        art_url = found[0]["artwork"]["large"]

        # Simulate external crawler or cross-site preview with an arbitrary Referer
        resp = stack.client.get(
            art_url,
            headers={"User-Agent": "facebookexternalhit/1.1", "Referer": "https://t.me/"},
        )
        assert resp.status_code == 200
        assert resp.content == PNG
        assert resp.headers.get("access-control-allow-origin") == "*"

    def test_server_robots_txt_allows_seo_og_and_art_crawling(self) -> None:
        from fastapi.testclient import TestClient
        import app as server_app

        with TestClient(server_app.app) as client:
            robots = client.get("/robots.txt")
            assert robots.status_code == 200
            assert "Allow: /api/v1/og.png" in robots.text
            assert "Allow: /api/v1/art/" in robots.text
            assert "Allow: /share/" in robots.text
            assert "Disallow: /\n" not in robots.text


class TestCloudflareTunnelKeeper:
    def test_binary_resolution_and_disabled_when_token_empty(self) -> None:
        assert resolve_binary_name("Linux", "x86_64") == "cloudflared-linux-amd64"
        assert resolve_binary_name("Linux", "aarch64") == "cloudflared-linux-arm64"
        keeper = CloudflareTunnelKeeper("")
        assert keeper.enabled is False
        assert keeper.diagnostics()["enabled"] is False
