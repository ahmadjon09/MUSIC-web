"""The primary source: parsing, resilient fetching, search addressing, fallbacks.

No network: pages come from ``tests/fixtures`` and transport is ``httpx.MockTransport``.
"""

from __future__ import annotations

import asyncio
import os
import random
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

os.environ.setdefault("SESSION_SECRET", "primary-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.services.catalog.fetcher import (  # noqa: E402
    UA_PROFILES,
    CircuitBreaker,
    SourceBlocked,
    SourceFetcher,
    SourceUnavailable,
    decode_page,
    looks_like_challenge,
)
from src.services.catalog.ids import (  # noqa: E402
    is_primary_artist,
    is_primary_track,
    primary_artist_id,
    primary_track_id,
    validate_artist_id,
    validate_track_id,
)
from src.services.catalog.parser import (  # noqa: E402
    extract_url,
    normalize_path,
    parse_duration,
    parse_listing,
    parse_music_pages,
)
from src.services.catalog.primary import PrimarySource  # noqa: E402
from src.services.catalog.shape import primary_ids, primary_track  # noqa: E402
from src.services.catalog.text import clean, match_score, norm_key  # noqa: E402

FIXTURES = Path(__file__).parent / "fixtures"
ORIGIN = "http://source.example.test"


def page(name: str) -> str:
    return (FIXTURES / f"{name}.html").read_text(encoding="utf-8")


# --------------------------------------------------------------------------- #
# parsing
# --------------------------------------------------------------------------- #
class TestParser:
    def test_structured_rows(self) -> None:
        listing = parse_listing(page("listing_structured"), ORIGIN)
        assert listing.strategy == "structured"
        assert not listing.drifted
        # four blocks in the fixture, the fourth repeats the first: deduplicated
        assert len(listing.rows) == 3
        first = listing.rows[0]
        assert (first.artist, first.title) == ("Rayhon", "Sevgi")
        assert first.duration_s == 190
        assert first.mp3_url.startswith("https://media7.example.test/dl/9f2c41aa/")
        assert first.page_path == "/song/Rayhon-Sevgi-48151623/"
        assert first.artist_path == "/artist/1042-rayhon/"

    def test_markdown_wrapped_address_is_unwrapped(self) -> None:
        listing = parse_listing(page("listing_structured"), ORIGIN)
        second = listing.rows[1]
        assert second.mp3_url == "https://media7.example.test/dl/77be10c2/Ummon_-_Yomgir_(site.test).mp3"
        assert "](" not in second.mp3_url and "[" not in second.mp3_url

    def test_broken_percent_escape_in_internal_link(self) -> None:
        second = parse_listing(page("listing_structured"), ORIGIN).rows[1]
        # "%D0%=BD" was a damaged "%D0%BD": repaired, so the path is a valid request target
        assert "%=" not in (second.page_path or "")
        assert second.page_path == "/song/Ummon-Yomg%D0%BDir-48151624/"

    def test_entities_and_cyrillic_and_long_durations(self) -> None:
        rows = parse_listing(page("listing_structured"), ORIGIN).rows
        assert rows[1].title == "Yomg'ir"  # &#039; decoded
        assert (rows[2].artist, rows[2].title) == ("Шахзода", "Мени унутма")
        assert rows[2].duration_s == 3750  # 1:02:30

    def test_layout_drift_falls_back_and_is_flagged(self) -> None:
        listing = parse_listing(page("listing_drifted"), ORIGIN)
        assert listing.strategy == "attributes"
        assert listing.drifted
        assert [(r.artist, r.title) for r in listing.rows] == [
            ("Gulsanam Mamazoitova", "Sen yo'q"),
            ("Ozodbek Nazarbekov", "Xayr"),
        ]

    def test_last_resort_reads_file_names(self) -> None:
        listing = parse_listing(page("listing_raw"), ORIGIN)
        assert listing.strategy == "raw"
        assert listing.drifted
        assert {(r.artist, r.title) for r in listing.rows} == {
            ("Sevara Nazarkhan", "Yor-yor"),
            ("Ruslan Sharipov", "Zhdu"),
        }

    def test_challenge_and_empty_pages_yield_nothing(self) -> None:
        challenge = parse_listing(page("challenge"), ORIGIN)
        assert challenge.rows == [] and challenge.challenge
        assert looks_like_challenge(page("challenge"))
        assert not looks_like_challenge(page("listing_structured"))
        empty = parse_listing(page("empty_big"), ORIGIN)
        assert empty.rows == [] and not empty.drifted
        assert parse_listing("", ORIGIN).rows == []

    def test_track_page_cards_keep_their_cover_duration_and_download_action(self) -> None:
        listing = parse_music_pages(page("listing_pages"), "https://music.example.test")
        assert len(listing.rows) == 3
        first = listing.rows[0]
        assert (first.artist, first.title, first.duration_s) == ("Xamdam Sobirov", "Peshta", 178)
        assert first.page_path == "/music/xamdam-sobirov-peshta"
        assert first.mp3_url == "https://music.example.test/music/xamdam-sobirov-peshta/download"
        assert first.image_url == "https://music.example.test/storage/covers/2026/peshta.webp"
        assert (listing.rows[1].artist, listing.rows[1].title, listing.rows[1].duration_s) == (
            "Munisa Rizayeva", "Adolar etma", 221
        )
        short_artist = listing.rows[2]
        assert (short_artist.artist, short_artist.title, short_artist.duration_s) == (
            "Uzmir", "Kuz faslida", 235
        )
        assert short_artist.artist_path == "/artist/uzmir"
        assert short_artist.image_url == "https://music.example.test/storage/covers/2026/kuz.webp"
        assert listing.strategy == "structured" and not listing.drifted

    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            ("https://a.test/x.mp3", "https://a.test/x.mp3"),
            ("[https://a.test/x_(t).mp3](https://a.test/x_(t).mp3)", "https://a.test/x_(t).mp3"),
            ("  <https://a.test/x.mp3>  ", "https://a.test/x.mp3"),
            ("javascript:alert(1)", None),
            ("/relative/x.mp3", None),
            ("", None),
            (None, None),
        ],
    )
    def test_extract_url(self, value: str | None, expected: str | None) -> None:
        assert extract_url(value) == expected

    @pytest.mark.parametrize(
        ("text", "seconds"),
        [("3:10", 190), ("0:45", 45), ("1:02:30", 3750), ("", 0), (None, 0), ("soon", 0)],
    )
    def test_parse_duration(self, text: str | None, seconds: int) -> None:
        assert parse_duration(text) == seconds

    def test_normalize_path_stays_on_the_source(self) -> None:
        assert normalize_path("/song/A-1/", ORIGIN) == "/song/A-1/"
        assert normalize_path(f"{ORIGIN}/song/A-1/", ORIGIN) == "/song/A-1/"
        assert normalize_path("https://elsewhere.example.test/song/A-1/", ORIGIN) is None
        assert normalize_path("#", ORIGIN) is None


class TestText:
    def test_watermarks_are_stripped_by_shape_not_by_name(self) -> None:
        assert clean("Sevgi_(anything.net)") == "Sevgi"
        assert clean("Sevgi - some-site.com") == "Sevgi"
        assert clean("Sevgi (feat. Someone)") == "Sevgi (feat. Someone)"

    def test_same_recording_collapses_across_spellings(self) -> None:
        assert norm_key("Rayhon", "Sevgi (Official Video)") == norm_key("RAYHON", "Sevgi")
        assert norm_key("A", "Song feat. B") == norm_key("A", "Song")
        assert norm_key("Шахзода", "Мени унутма") == norm_key("шахзода", "МЕНИ УНУТМА")

    def test_match_score_orders_candidates(self) -> None:
        exact = match_score("Rayhon", "Sevgi", "Rayhon", "Sevgi")
        sibling = match_score("Rayhon", "Sevgi", "Rayhon", "Another song")
        stranger = match_score("Rayhon", "Sevgi", "Someone", "Else")
        assert exact > sibling > stranger
        assert 0.0 <= stranger <= exact <= 1.0


class TestIds:
    def test_primary_ids_are_stable_and_opaque(self) -> None:
        a = primary_track_id("/song/Rayhon-Sevgi-48151623/")
        assert a == primary_track_id("/song/Rayhon-Sevgi-48151623/")
        assert a != primary_track_id("/song/Other-1/")
        assert is_primary_track(a) and validate_track_id(a) == a
        assert "song" not in a and "rayhon" not in a.lower()
        artist = primary_artist_id("/artist/1042-rayhon/")
        assert is_primary_artist(artist) and validate_artist_id(artist) == artist

    def test_artist_identity_does_not_depend_on_page_link_presence(self) -> None:
        from dataclasses import replace

        row = parse_listing(page("listing_structured"), ORIGIN).rows[0]
        assert primary_ids(row)[1] == primary_ids(replace(row, artist_path=None))[1]

    @pytest.mark.parametrize("bad", ["", "../etc/passwd", "p123", "pZZZZZZZZZZZZZZZZ", "q" * 15, "12 3", "http://x"])
    def test_malformed_ids_are_rejected(self, bad: str) -> None:
        with pytest.raises(Exception) as caught:
            validate_track_id(bad)
        assert getattr(caught.value, "status", None) == 404

    def test_numeric_discovery_ids_remain_valid(self) -> None:
        assert validate_track_id("1234567890") == "1234567890"
        assert validate_artist_id("42") == "42"


class TestPublishedShape:
    def test_primary_track_never_exposes_the_origin(self) -> None:
        row = parse_listing(page("listing_structured"), ORIGIN).rows[0]
        payload, entry, artist = primary_track(row)
        blob = repr(payload)
        for secret in ("example.test", "media7", ".mp3", "/song/", "/artist/1042", "48151623", "rayhon-sevgi"):
            assert secret not in blob
        assert payload["id"] == entry.id and is_primary_track(payload["id"])
        assert payload["artwork"]["medium"].startswith("/api/v1/art/")
        assert payload["permalink_url"] == "" and payload["waveform_url"] is None
        assert payload["duration_ms"] == 190_000
        # the private reference needed to play it is kept server-side
        assert entry.ref["mp3"].startswith("https://media7.example.test/")
        assert artist is not None and payload["artist"]["avatar_url"].startswith("/api/v1/art/artist/")

    def test_overlong_mixes_are_not_playable(self) -> None:
        row = parse_listing(page("listing_structured"), ORIGIN).rows[2]  # 1:02:30
        payload, _entry, _artist = primary_track(row, 30 * 60 * 1000)
        assert payload["playable"] is False


# --------------------------------------------------------------------------- #
# fetching
# --------------------------------------------------------------------------- #
def mock_fetcher(
    handler: Callable[[httpx.Request], httpx.Response],
    **kwargs: Any,
) -> SourceFetcher:
    async def no_sleep(_seconds: float) -> None:
        return None

    params: dict[str, Any] = {
        "min_interval": 0,
        "url_guard": None,
        "sleep": no_sleep,
        "rng": random.Random(7),
        "transport_factory": lambda _ident: httpx.MockTransport(handler),
    }
    params.update(kwargs)
    return SourceFetcher(ORIGIN, **params)


def ok_page(name: str = "listing_structured") -> httpx.Response:
    return httpx.Response(200, text=page(name), headers={"content-type": "text/html; charset=utf-8"})


class TestFetcher:
    async def test_requests_look_like_a_browser(self) -> None:
        seen: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return ok_page()

        fetcher = mock_fetcher(handler)
        result = await fetcher.get_html("/?mp3=test")
        assert result.status == 200 and "chkd" in result.text
        headers = seen[0].headers
        assert headers["user-agent"] in {profile.ua for profile in UA_PROFILES}
        assert "text/html" in headers["accept"]
        assert headers["accept-language"]
        assert headers["sec-fetch-mode"] == "navigate"
        assert headers["upgrade-insecure-requests"] == "1"
        await fetcher.aclose()

    async def test_identity_rotates_after_a_block(self) -> None:
        agents: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            agents.append(request.headers["user-agent"])
            if len(agents) == 1:
                return httpx.Response(403, text="forbidden")
            return ok_page()

        fetcher = mock_fetcher(handler)
        result = await fetcher.get_html("/")
        assert result.status == 200
        assert fetcher.blocked == 1 and fetcher.ok == 1
        assert len(agents) == 2
        await fetcher.aclose()

    async def test_challenge_page_is_treated_as_a_block_then_gives_up_quietly(self) -> None:
        from src.services.catalog.fetcher import SourceBlocked

        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, text=page("challenge"))

        fetcher = mock_fetcher(handler, retries=1)
        with pytest.raises(SourceBlocked):
            await fetcher.get_html("/")
        assert fetcher.blocked == 2
        await fetcher.aclose()

    async def test_http_451_is_reported_as_geo_blocked(self) -> None:
        from src.services.catalog.fetcher import SourceBlocked

        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(451, text="Unavailable For Legal Reasons")

        fetcher = mock_fetcher(handler, retries=0)
        with pytest.raises(SourceBlocked) as exc_info:
            await fetcher.get_html("/?mp3=test")
        assert exc_info.value.code == "geo_blocked"
        assert fetcher.last_error == "geo_blocked"
        assert fetcher.blocked == 1
        await fetcher.aclose()

    async def test_server_errors_are_retried(self) -> None:
        calls = {"n": 0}

        def handler(_request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            return httpx.Response(500, text="oops") if calls["n"] < 3 else ok_page()

        fetcher = mock_fetcher(handler, retries=2)
        assert (await fetcher.get_html("/")).status == 200
        assert calls["n"] == 3
        await fetcher.aclose()

    async def test_missing_page_is_an_empty_result_not_an_error(self) -> None:
        fetcher = mock_fetcher(lambda _r: httpx.Response(404, text="nope"))
        result = await fetcher.get_html("/song/gone/")
        assert result.status == 404 and result.text == ""
        assert fetcher.breaker.state == "closed"
        await fetcher.aclose()

    async def test_never_leaves_the_origin(self) -> None:
        fetcher = mock_fetcher(lambda _r: ok_page())
        with pytest.raises(SourceUnavailable):
            await fetcher.get_html("https://elsewhere.example.test/x")
        await fetcher.aclose()

    async def test_body_is_capped(self) -> None:
        big = "<html>" + ("x" * 50_000) + "</html>"
        fetcher = mock_fetcher(lambda _r: httpx.Response(200, text=big), max_bytes=10_000)
        result = await fetcher.get_html("/")
        assert len(result.text) <= 10_000
        await fetcher.aclose()

    async def test_circuit_breaker_opens_then_recovers(self) -> None:
        clock = {"t": 1000.0}
        state = {"healthy": False, "calls": 0}

        def handler(_request: httpx.Request) -> httpx.Response:
            state["calls"] += 1
            return ok_page() if state["healthy"] else httpx.Response(500, text="down")

        breaker = CircuitBreaker(threshold=2, open_seconds=30, clock=lambda: clock["t"])
        fetcher = mock_fetcher(handler, retries=0, breaker=breaker, clock=lambda: clock["t"])
        for _ in range(2):
            with pytest.raises(SourceUnavailable):
                await fetcher.get_html("/")
        assert breaker.state == "open"
        before = state["calls"]
        with pytest.raises(SourceUnavailable):
            await fetcher.get_html("/")  # answered instantly, no request made
        assert state["calls"] == before
        clock["t"] += 31
        state["healthy"] = True
        assert (await fetcher.get_html("/")).status == 200
        assert breaker.state == "closed"
        await fetcher.aclose()

    async def test_proxy_rotation_cools_a_failing_proxy(self) -> None:
        proxies = ("http://proxy-a.example.test:8080", "http://proxy-b.example.test:8080")
        fetcher = mock_fetcher(lambda _r: ok_page(), proxies=proxies)
        first = fetcher.identity()
        assert first.proxy in proxies
        fetcher._retire(first, blocked=True)  # noqa: SLF001
        snapshot = fetcher.snapshot()
        assert snapshot["proxies"] == 2 and snapshot["proxies_cooling"] == 1
        # the cooling proxy is not picked again while the other is live
        picks = {fetcher._pick_proxy() for _ in range(20)}  # noqa: SLF001
        assert picks == {p for p in proxies if p != first.proxy}
        await fetcher.aclose()

    def test_decode_page_uses_meta_charset(self) -> None:
        html = '<meta charset="windows-1251"><b>Шахзода</b>'.encode("cp1251")
        assert "Шахзода" in decode_page(html, None)
        assert decode_page("Привет".encode(), None) == "Привет"


# --------------------------------------------------------------------------- #
# the primary source facade
# --------------------------------------------------------------------------- #
def make_primary(handler: Callable[[httpx.Request], httpx.Response]) -> PrimarySource:
    settings = Settings(
        session_secret="x",
        primary_source_url=f"{ORIGIN}/?mp3={{query}}",
        primary_cache_ttl_seconds=60,
        primary_stale_seconds=3600,
    )
    return PrimarySource(settings, fetcher=mock_fetcher(handler))


class TestPrimarySource:
    def test_search_address_is_the_documented_one_with_an_encoded_query(self) -> None:
        primary = make_primary(lambda _r: ok_page())
        url = primary.search_url("Шахзода  Мени & унутма")
        parts = urlsplit(url)
        assert f"{parts.scheme}://{parts.netloc}" == ORIGIN
        assert parts.path == "/"
        assert parse_qs(parts.query) == {"mp3": ["Шахзода Мени & унутма"]}  # whitespace collapsed
        assert "&%20" not in url and " " not in url  # the ampersand is encoded, not a separator

    async def test_search_hits_the_encoded_address_and_caches(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return ok_page()

        primary = make_primary(handler)
        rows = await primary.search("rayhon sevgi")
        assert len(rows) == 3
        assert requests[0].url.params["mp3"] == "rayhon sevgi"
        await primary.search("rayhon sevgi")
        assert len(requests) == 1  # second call served from cache
        assert primary.last_strategy == "structured" and primary.drift_events == 0
        await primary.close()

    async def test_layout_drift_is_counted_not_shown(self) -> None:
        primary = make_primary(lambda _r: ok_page("listing_drifted"))
        rows = await primary.search("anything")
        assert len(rows) == 2  # users still get results
        assert primary.drift_events == 1
        state, _ms, code = await primary.probe()
        assert (state, code) == ("degraded", "layout_drift")
        await primary.close()

    async def test_stale_results_survive_an_outage(self) -> None:
        mode = {"fail": False}

        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, text="down") if mode["fail"] else ok_page()

        primary = make_primary(handler)
        assert len(await primary.search("rayhon")) == 3
        mode["fail"] = True
        # a forced refresh fails, the stale copy is still there for the next reader
        with pytest.raises(SourceUnavailable):
            await primary.search("rayhon", fresh=True)
        assert len(await primary.search("rayhon")) == 3
        await primary.close()

    async def test_probe_reports_down_with_a_code_and_never_raises(self) -> None:
        primary = make_primary(lambda _r: httpx.Response(500, text="down"))
        state, _ms, code = await primary.probe()
        assert state == "down" and code
        await primary.close()

    async def test_disabled_source_is_inert(self) -> None:
        primary = PrimarySource(Settings(session_secret="x", primary_source_url=""))
        assert primary.enabled is False
        assert await primary.search("anything") == []
        assert (await primary.probe())[0] == "down"
        await primary.close()

    async def test_audio_address_is_refreshed_from_the_song_page(self) -> None:
        from src.services.catalog.directory import DirTrack

        fresh = page("listing_structured").replace("9f2c41aa", "fresh0001")

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.startswith("/song/"):
                return httpx.Response(200, text=fresh, headers={"content-type": "text/html; charset=utf-8"})
            return ok_page()

        primary = make_primary(handler)
        row = parse_listing(page("listing_structured"), ORIGIN).rows[0]
        _payload, entry, _artist = primary_track(row)
        stale: DirTrack = entry
        new_url = await primary.refresh_audio(stale)
        assert new_url is not None and "fresh0001" in new_url
        await primary.close()


    def test_default_primary_source_url_is_configured_and_enabled(self, monkeypatch: pytest.MonkeyPatch) -> None:
        from src.core.config import get_settings
        from src.core.endpoints import endpoint

        monkeypatch.delenv("PRIMARY_SOURCE_URL", raising=False)
        get_settings.cache_clear()
        default_url = endpoint("PRIMARY_SOURCE_URL")
        assert default_url.startswith("https://") and "{query}" in default_url
        primary = PrimarySource(get_settings())
        assert primary.enabled is True
        assert primary.origin.startswith("https://")
        get_settings.cache_clear()

    def test_restricted_rows_without_duration_or_mp3_are_skipped_while_public_rows_parse(self) -> None:
        html = """
        <div id="container"><div class="results">
          <div class="chkd" data-mp3="https://media7.example.test/file/tok1/public-song.mp3">
            <h2 class="track__name"><span class="title">
              <a class="track__artist" href="/artist/100-artist/"><b>Artist One</b></a> -
              <a class="track__title" href="/song/200-public-song/">Public Song</a>
            </span></h2>
            <div class="left-b"><span class="dur">3:24</span></div>
          </div>
          <div class="chkd">
            <h2 class="track__name"><span class="title">
              <a class="track__artist" href="/artist/100-artist/"><b>Artist One</b></a> -
              <a class="track__title" href="/song/201-restricted-song/">Restricted No Audio</a>
            </span></h2>
          </div>
          <div class="chkd" data-mp3="https://media7.example.test/file/tok2/no-dur.mp3">
            <h2 class="track__name"><span class="title">
              <a class="track__artist" href="/artist/100-artist/"><b>Artist One</b></a> -
              <a class="track__title" href="/song/202-no-dur/">Missing Duration</a>
            </span></h2>
          </div>
          <div class="chkd" data-mp3="https://media7.example.test/file/tok3/not-an-audio.html">
            <h2 class="track__name"><span class="title">
              <a class="track__artist" href="/artist/100-artist/"><b>Artist One</b></a> -
              <a class="track__title" href="/song/203-bad-ext/">Bad Extension</a>
            </span></h2>
            <div class="left-b"><span class="dur">2:10</span></div>
          </div>
        </div></div>
        """
        listing = parse_listing(html, ORIGIN)
        assert listing.strategy == "structured"
        assert len(listing.rows) == 1
        row = listing.rows[0]
        assert row.artist == "Artist One"
        assert row.title == "Public Song"
        assert row.duration_s == 204
        assert row.page_path == "/song/200-public-song/"

    def test_single_song_onesongblock_page_parses_hero_and_related_without_duplicates(self) -> None:
        html = f"""
        <html><head><link rel="canonical" href="{ORIGIN}/song/555-hero-track/" /></head>
        <body>
          <div class="onesongblock">
            <h3 class="onesongblock-name">
              <span class="onesongblock-name-artist"><a href="/artist/77-hero/">Hero Artist</a></span> -
              <span class="onesongblock-name-title">Hero Track</span>
            </h3>
            <span class="onesongblock-duration">4:05</span>
            <div class="onesongblock-btns">
              <a class="onesongblock-play" data-mp3="https://media7.example.test/file/fresh99/hero-track.mp3">Play</a>
              <a class="onesongblock-dl" href="https://media7.example.test/file/fresh99/hero-track.mp3">Download</a>
            </div>
          </div>
          <div class="results">
            <div class="chkd" data-mp3="https://media7.example.test/file/rel1/related.mp3">
              <span class="title">
                <a class="track__artist" href="/artist/77-hero/">Hero Artist</a>
                <a class="track__title" href="/song/556-related/">Related Song</a>
              </span>
              <span class="dur">2:50</span>
            </div>
          </div>
        </body></html>
        """
        listing = parse_listing(html, ORIGIN)
        assert len(listing.rows) == 2
        hero = listing.rows[0]
        assert hero.page_path == "/song/555-hero-track/"
        assert hero.artist == "Hero Artist"
        assert hero.title == "Hero Track"
        assert hero.duration_s == 245
        assert "fresh99" in hero.mp3_url

    async def test_audio_address_is_refreshed_from_onesongblock_song_page(self) -> None:
        from src.services.catalog.directory import DirTrack

        song_html = """
        <html><head><link rel="canonical" href="https://catalog.example.test/song/48151623/rayhon-sevgi/" /></head>
        <body>
          <div class="onesongblock">
            <h3 class="onesongblock-name">
              <span class="onesongblock-name-artist">Rayhon</span>
              <span class="onesongblock-name-title">Sevgi</span>
            </h3>
            <span class="onesongblock-duration">3:10</span>
            <div class="onesongblock-btns">
              <a class="onesongblock-play" data-mp3="https://media7.example.test/dl/onesong999/rayhon-sevgi.mp3">Play</a>
            </div>
          </div>
        </body></html>
        """

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.startswith("/song/"):
                return httpx.Response(200, text=song_html, headers={"content-type": "text/html; charset=utf-8"})
            return ok_page()

        primary = make_primary(handler)
        row = parse_listing(page("listing_structured"), ORIGIN).rows[0]
        _payload, entry, _artist = primary_track(row)
        stale: DirTrack = entry
        new_url = await primary.refresh_audio(stale)
        assert new_url is not None and "onesong999" in new_url
        await primary.close()


async def test_concurrent_identical_searches_share_one_request() -> None:
    calls = {"n": 0}

    async def slow(_request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        await asyncio.sleep(0.05)
        return ok_page()

    primary = make_primary(slow)  # type: ignore[arg-type]
    results = await asyncio.gather(*(primary.search("same query") for _ in range(6)))
    assert all(len(r) == 3 for r in results)
    assert calls["n"] == 1
    await primary.close()


class TestPrimarySource404AndErrorVisibility:
    async def test_listing_404_without_tracks_is_an_empty_search_not_a_fault(self) -> None:
        """A 404 with an empty body means "no results for this query".

        It used to raise, count as a blocked request and trip the shared circuit
        breaker: a handful of searches for a word the source has nothing for took the
        whole catalogue down and made the status page say ``breaker: open`` with
        ``last_error: http_404``.
        """
        primary = make_primary(lambda _r: httpx.Response(404, text="<html><body>Not found</body></html>"))
        for query in ("ukam", "yoq", "topilmadi", "nima", "hech", "narsa", "boshqa", "qidiruv"):
            assert await primary.search(query) == []
        assert primary.fetcher.breaker.state == "closed"
        assert primary.fetcher.last_error is None
        assert primary.fetcher.blocked == 0
        # ... but the "no results" answers are still visible to an operator.
        assert primary.fetcher.not_found == 8
        assert primary.fetcher.snapshot()["last_not_found_age_s"] is not None
        await primary.close()

    async def test_listing_404_with_a_body_and_no_tracks_is_still_a_fault(self) -> None:
        # A challenge page or a drifted layout served with 404 is the source refusing us,
        # and that must still count (and still open the breaker).
        primary = make_primary(lambda _r: httpx.Response(404, text="<html><body>" + "x" * 20_000 + "</body></html>"))
        with pytest.raises(SourceBlocked) as caught:
            await primary.search("ukam")
        assert caught.value.code == "http_404"
        assert primary.fetcher.last_error == "http_404"
        assert primary.fetcher.not_found == 0
        await primary.close()

    async def test_probe_does_not_call_the_source_down_for_one_empty_query(self) -> None:
        primary = make_primary(lambda _r: httpx.Response(404, text="<html><body>Not found</body></html>"))
        state, _ms, code = await primary.probe()
        assert state == "degraded" and code == "no_rows"
        assert primary.fetcher.breaker.state == "closed"
        await primary.close()

    async def test_listing_404_with_playable_rows_salvages_tracks(self) -> None:
        html = page("listing_structured")
        primary = make_primary(
            lambda _r: httpx.Response(404, text=html, headers={"content-type": "text/html; charset=utf-8"})
        )
        rows = await primary.search("rayhon")
        assert len(rows) == 3
        assert primary.last_strategy == "structured"
        await primary.close()

    async def test_404_with_geo_block_marker_reports_geo_blocked_even_on_item_page(self) -> None:
        fetcher = mock_fetcher(lambda _r: httpx.Response(404, text="<html>Not available in your country</html>"))
        with pytest.raises(SourceBlocked) as caught:
            await fetcher.get_html("/song/123/")
        assert caught.value.code == "geo_blocked"
        assert fetcher.last_error == "geo_blocked"
        await fetcher.aclose()

    async def test_unsafe_url_is_caught_counted_and_logged(self, caplog: pytest.LogCaptureFixture) -> None:
        from src.core.netsafe import UnsafeUrl

        async def reject(_url: str) -> None:
            raise UnsafeUrl("Refusing private address.")

        async def no_sleep(_seconds: float) -> None:
            return None

        fetcher = SourceFetcher(
            ORIGIN,
            min_interval=0,
            retries=1,
            transport_factory=lambda _i: httpx.MockTransport(lambda _r: ok_page()),
            url_guard=reject,
            sleep=no_sleep,
        )
        with caplog.at_level("WARNING", logger="auralis.source"):
            with pytest.raises(SourceUnavailable) as caught:
                await fetcher.get_html("/?mp3=test", allow_404=False)
        assert caught.value.code == "unsafe_url"
        assert fetcher.last_error == "unsafe_url"
        assert fetcher.errors == 1
        assert any("primary source request failed" in rec.message for rec in caplog.records)
        await fetcher.aclose()

    async def test_empty_200_home_listing_logs_warning(self, caplog: pytest.LogCaptureFixture) -> None:
        primary = make_primary(
            lambda _r: httpx.Response(200, text="<html><body><main>No songs</main></body></html>")
        )
        with caplog.at_level("WARNING", logger="auralis.primary"):
            rows = await primary.home(fresh=True)
        assert rows == []
        assert any("zero parseable tracks" in rec.message for rec in caplog.records)
        await primary.close()

    async def test_uz_track_page_cards_strip_duration_split_artist_and_ignore_no_photo(self) -> None:
        html = """
        <main>
          <div class="track-card">
            <a href="https://uzmp3.net/music/gulsanam-mamazoitova-lavanda">
              <img src="https://uzmp3.net/storage/artists/nat66795585.webp" alt="Lavanda">
            </a>
            <a href="https://uzmp3.net/music/gulsanam-mamazoitova-lavanda">Gulsanam Mamazoitova</a>
            <a href="https://uzmp3.net/music/gulsanam-mamazoitova-lavanda">Lavanda</a>
            <span>03:54</span>
            <a href="https://uzmp3.net/music/gulsanam-mamazoitova-lavanda">Gulsanam Mamazoitova - Lavanda qo'shig'ini yuklab olish</a>
          </div>
          <div class="track-card">
            <a href="/music/farhod-tajimetov-onamni-sochida-oqlar">
              <img src="/images/no_photo.webp" alt="Onamni sochida oqlar">
              <div>Farhod Tajimetov</div>
              <div>Onamni sochida oqlar</div>
              <span>03:37</span>
            </a>
          </div>
          <audio src="https://uzmp3.net/player/sample.mp3"></audio>
        </main>
        """
        primary = make_primary(
            lambda _r: httpx.Response(200, text=html, headers={"content-type": "text/html; charset=utf-8"})
        )
        # Override origin to match uzmp3.net for path normalization in this fixture
        primary.origin = "https://uzmp3.net"
        rows = await primary.search("gulsanam")
        assert len(rows) == 2
        assert (rows[0].artist, rows[0].title, rows[0].duration_s) == ("Gulsanam Mamazoitova", "Lavanda", 234)
        assert rows[0].image_url == "https://uzmp3.net/storage/artists/nat66795585.webp"
        assert (rows[1].artist, rows[1].title, rows[1].duration_s) == ("Farhod Tajimetov", "Onamni sochida oqlar", 217)
        assert rows[1].image_url is None
        await primary.close()

    def test_drifted_attributes_strips_duration_and_recovers_cover_and_artist(self) -> None:
        html = """
        <div class="row">
          <img data-src="/storage/covers/lavanda.webp" />
          <span>Gulsanam Mamazoitova</span>
          <span>Lavanda</span>
          <span>03:54</span>
          <button data-url="https://media3.example.test/f/Gulsanam_Mamazoitova_-_Lavanda.mp3">play</button>
        </div>
        """
        listing = parse_listing(html, ORIGIN)
        assert len(listing.rows) == 1
        row = listing.rows[0]
        assert (row.artist, row.title, row.duration_s) == ("Gulsanam Mamazoitova", "Lavanda", 234)
        assert row.image_url == f"{ORIGIN}/storage/covers/lavanda.webp"


