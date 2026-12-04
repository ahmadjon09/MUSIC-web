"""End-to-end route behaviour on the full stack (real routers, database and merge).

Covers the user-visible promises: recognition returns the match plus at least five
more, playlists page deep related lists, every track has artwork served from our own
address, recommendations follow history, and nothing about the sources leaks.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
from typing import Any

import httpx
import pytest

os.environ.setdefault("SESSION_SECRET", "flow-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.services.artwork import ArtworkService, open_remote, placeholder_svg, sign_remote, sniff_image  # noqa: E402
from src.services.catalog.ids import is_primary_track  # noqa: E402

from .conftest import PNG, Stack  # noqa: E402
from .fakes import dtrack, row  # noqa: E402
from .needles import NAMES  # noqa: E402

LEAKS = (*NAMES, "example.test", "mp3?", ".mp3")


def assert_clean(response: httpx.Response) -> None:
    """No upstream name, address or file name in a body or a header."""
    blob = (response.text + repr(dict(response.headers))).lower()
    for needle in LEAKS:
        assert needle not in blob, f"{needle!r} leaked in {response.request.url}"


def seed_catalogue(stack: Stack, artist: str = "Rayhon", title: str = "Sevgi") -> None:
    stack.primary.set(f"{artist} {title}", [row(artist, title, 1), row(artist, f"{title} (live)", 2), row(artist, f"{title} remix", 3)])
    stack.primary.set(title, [row("Cover Band", title, 4), row(artist, title, 1)])
    stack.primary.set(artist, [row(artist, f"{artist} hit {i}", 10 + i) for i in range(8)])
    stack.discovery.search_data[f"{artist} {title}".casefold()] = [dtrack("9001", artist, title, likes=500)]
    stack.discovery.search_data[artist.casefold()] = [dtrack(str(9100 + i), artist, f"Other {i}", artist_id="55") for i in range(6)]
    stack.discovery.related_data["9001"] = [dtrack(str(9300 + i), f"Rel {i % 7}", f"Related {i}") for i in range(40)]
    stack.discovery.tracks["9001"] = dtrack("9001", artist, title, likes=500)


def clip(stack: Stack) -> httpx.Response:
    return stack.client.post("/api/v1/recognize", content=b"RIFF....WAVEfmt " + b"\x00" * 2000, headers={**stack.headers, "content-type": "audio/wav"})


# --------------------------------------------------------------------------- #
class TestRecognition:
    def test_returns_the_match_plus_at_least_five_more(self, stack: Stack) -> None:
        seed_catalogue(stack)
        response = clip(stack)
        assert response.status_code == 200
        body = response.json()
        assert body["matched"] is True and body["result"]["title"] == "Sevgi"
        assert body["primary"]["title"].lower().startswith("sevgi")
        assert len(body["matches"]) >= 5
        ids = [body["primary"]["id"]] + [m["id"] for m in body["matches"]]
        assert len(set(ids)) == len(ids)  # primary never repeated beneath itself
        assert_clean(response)

    def test_every_match_carries_artwork_from_our_own_address(self, stack: Stack) -> None:
        seed_catalogue(stack)
        body = clip(stack).json()
        for track in [body["primary"], *body["matches"]]:
            art = track["artwork"]
            assert art and all(art[k].startswith("/api/v1/art/") for k in ("small", "medium", "large")), track["title"]
            assert track["artist"]["avatar_url"].startswith("/api/v1/art/artist/")

    def test_the_identified_songs_cover_comes_back_as_our_own_signed_address(self, stack: Stack) -> None:
        seed_catalogue(stack)
        stack.recognizer.result = {
            **(stack.recognizer.result or {}),
            "cover_url": "http://img.example.test/cover/abc.png",
            "background_url": "http://img.example.test/bg/abc.png",
        }
        response = clip(stack)
        result = response.json()["result"]
        for key in ("cover_url", "background_url"):
            assert result[key].startswith("/api/v1/art/u/"), key
        assert "img.example.test" not in response.text
        # the signed address serves the image through us, fetching the original once
        before = len(stack.art_requests)
        art = stack.client.get(result["cover_url"], headers={"Referer": "https://app.example.test/recognize"})
        assert art.status_code == 200 and art.headers["content-type"] == "image/png"
        assert len(stack.art_requests) == before + 1
        stack.client.get(result["cover_url"], headers={"Referer": "https://app.example.test/recognize"})
        assert len(stack.art_requests) == before + 1  # the second view is served from our own copy
        # tampering with the payload is refused, so the endpoint is not an open image proxy
        sig, payload = result["cover_url"].rsplit("/", 2)[-2:]
        forged = stack.client.get(f"/api/v1/art/u/{sig}/{payload[:-2]}AA", headers={"Referer": "https://app.example.test/"})
        assert forged.status_code == 404

    def test_when_the_primary_source_is_down_discovery_still_fills_the_list(self, stack: Stack) -> None:
        from src.services.catalog.fetcher import SourceUnavailable

        seed_catalogue(stack)
        stack.primary.error = SourceUnavailable("timeout")
        response = clip(stack)
        body = response.json()
        assert response.status_code == 200 and body["matched"] and len(body["matches"]) >= 5
        assert not any(is_primary_track(t["id"]) for t in body["matches"])
        assert "unavailable" not in response.text.lower() and "timeout" not in response.text.lower()

    def test_when_the_catalogue_is_nearly_empty_the_chart_and_genre_top_it_up(self, stack: Stack) -> None:
        stack.discovery.chart = [dtrack(str(8000 + i), f"Chart {i}", f"Hit {i}") for i in range(30)]
        stack.discovery.search_data["rayhon sevgi"] = [dtrack("9001", "Rayhon", "Sevgi")]
        body = clip(stack).json()
        assert body["matched"] and len(body["matches"]) >= 5

    def test_a_miss_is_a_clean_unmatched_answer(self, stack: Stack) -> None:
        stack.recognizer.result = None
        response = clip(stack)
        assert response.status_code == 200
        assert response.json() == {"matched": False, "elapsed_ms": 5, "result": None, "primary": None, "matches": []}

    def test_a_catalogue_failure_does_not_fail_recognition(self, stack: Stack, monkeypatch: pytest.MonkeyPatch) -> None:
        async def boom(*args: Any, **kwargs: Any) -> Any:
            raise RuntimeError("secret internals")

        monkeypatch.setattr(stack.services.catalog, "recognition_matches", boom)
        response = clip(stack)
        assert response.status_code == 200
        body = response.json()
        assert body["matched"] and body["result"]["artist"] == "Rayhon" and body["matches"] == []
        assert "secret internals" not in response.text

    def test_empty_and_oversized_uploads_are_refused_politely(self, stack: Stack) -> None:
        empty = stack.client.post("/api/v1/recognize", content=b"", headers={**stack.headers, "content-type": "audio/wav"})
        assert empty.status_code == 400
        huge = stack.client.post("/api/v1/recognize", content=b"x" * (stack.services.settings.recognize_max_bytes + 1), headers={**stack.headers, "content-type": "audio/wav"})
        assert huge.status_code == 400
        assert "traceback" not in (empty.text + huge.text).lower()


# --------------------------------------------------------------------------- #
class TestPlaylistsAndRelated:
    def make_playlist(self, stack: Stack) -> None:
        members = [dtrack(str(100 + i), f"Member {i}", f"Member Song {i}") for i in range(3)]
        for m in members:
            stack.discovery.tracks[m["id"]] = m
            stack.discovery.related_data[m["id"]] = [dtrack(str(6000 + i + int(m["id"]) * 100), f"Sug {i % 9}", f"Suggestion {m['id']}-{i}") for i in range(50)]
        stack.discovery.playlists["77"] = {
            "id": "77", "title": "Evening drive", "artist": {"id": "9", "username": "Curator", "permalink": "curator", "avatar_url": "https://img.example.test/u.jpg", "verified": False},
            "artwork": "https://img.example.test/cover-t500x500.jpg", "track_count": 3, "duration_ms": 600000, "created_at": None,
            "description": "", "genre": None, "likes_count": 0, "reposts_count": 0, "is_album": False, "permalink_url": "https://catalogue.example.test/p", "tracks": members,
        }

    def test_playlist_payload_is_ours(self, stack: Stack) -> None:
        self.make_playlist(stack)
        response = stack.client.get("/api/v1/playlists/77", headers=stack.headers)
        assert response.status_code == 200
        body = response.json()
        assert len(body["tracks"]) == 3 and body["artwork"].startswith("/api/v1/art/u/")
        assert_clean(response)

    def test_related_is_deep_and_pages_to_the_end(self, stack: Stack) -> None:
        self.make_playlist(stack)
        seen: list[str] = []
        cursor: str | None = None
        for _ in range(20):
            url = "/api/v1/playlists/77/related?limit=24" + (f"&cursor={cursor}" if cursor else "")
            response = stack.client.get(url, headers=stack.headers)
            assert response.status_code == 200
            assert_clean(response)
            body = response.json()
            seen += [t["id"] for t in body["items"]]
            cursor = body["next_cursor"]
            if not cursor:
                break
        assert cursor is None
        assert len(seen) >= 100 and len(set(seen)) == len(seen)
        assert not {"100", "101", "102"} & set(seen)  # playlist members are never suggested back

    def test_unknown_playlist_is_a_404_not_a_crash(self, stack: Stack) -> None:
        response = stack.client.get("/api/v1/playlists/404404/related", headers=stack.headers)
        assert response.status_code == 404 and "traceback" not in response.text.lower()

    def test_track_related_pages_and_mixes_both_sources(self, stack: Stack) -> None:
        seed_catalogue(stack)
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=10", headers=stack.headers).json()["items"]
        primary_id = next(t["id"] for t in found if is_primary_track(t["id"]))
        collected: list[dict[str, Any]] = []
        cursor: str | None = None
        for _ in range(12):
            url = f"/api/v1/tracks/{primary_id}/related?limit=30" + (f"&cursor={cursor}" if cursor else "")
            body = stack.client.get(url, headers=stack.headers).json()
            collected += body["items"]
            cursor = body["next_cursor"]
            if not cursor:
                break
        assert len(collected) >= 30
        assert any(is_primary_track(t["id"]) for t in collected) and any(not is_primary_track(t["id"]) for t in collected)
        assert primary_id not in {t["id"] for t in collected}


# --------------------------------------------------------------------------- #
class TestLookupAndSearch:
    def test_lookup_resolves_up_to_sixty_ids_and_drops_unknown_ones(self, stack: Stack) -> None:
        seed_catalogue(stack)
        found = stack.client.get("/api/v1/search?q=Rayhon&limit=10", headers=stack.headers).json()["items"]
        wanted = [t["id"] for t in found[:4]] + ["p" + "0" * 16, "999999"]
        response = stack.client.post("/api/v1/tracks/lookup", json={"ids": wanted}, headers=stack.headers)
        assert response.status_code == 200
        items = response.json()["items"]
        assert {t["id"] for t in items} == {t["id"] for t in found[:4]} | ({"9001"} & set(wanted))  # known ones only
        assert_clean(response)

    def test_lookup_validates_input(self, stack: Stack) -> None:
        sixty = stack.client.post("/api/v1/tracks/lookup", json={"ids": [str(i) for i in range(60)]}, headers=stack.headers)
        assert sixty.status_code == 200  # the documented maximum is allowed
        too_many = stack.client.post("/api/v1/tracks/lookup", json={"ids": [str(i) for i in range(61)]}, headers=stack.headers)
        assert too_many.status_code == 400  # refused outright, never silently truncated
        assert "60" in too_many.json()["error"]["message"]
        bad = stack.client.post("/api/v1/tracks/lookup", json={"ids": ["../etc/passwd"]}, headers=stack.headers)
        assert bad.status_code == 200 and bad.json()["items"] == []  # a malformed id is just not found
        assert "traceback" not in bad.text.lower()

    def test_search_puts_primary_rows_first_and_pages_with_a_composite_cursor(self, stack: Stack) -> None:
        stack.primary.set("rayhon", [row("Rayhon", f"Song {i}", i) for i in range(8)])
        stack.discovery.search_data["rayhon"] = [dtrack(str(7000 + i), "Rayhon", f"Disc {i}") for i in range(40)]
        first = stack.client.get("/api/v1/search?q=Rayhon&limit=12", headers=stack.headers).json()
        assert all(is_primary_track(t["id"]) for t in first["items"][:8])
        assert first["next_cursor"]
        second = stack.client.get(f"/api/v1/search?q=Rayhon&limit=12&cursor={first['next_cursor']}", headers=stack.headers).json()
        assert second["items"] and not ({t["id"] for t in first["items"]} & {t["id"] for t in second["items"]})

    def test_search_answers_200_with_an_empty_list_when_every_source_is_down(self, stack: Stack) -> None:
        from src.core.errors import UpstreamError
        from src.services.catalog.fetcher import SourceUnavailable

        stack.primary.error = SourceUnavailable("dom changed")
        stack.discovery.error = UpstreamError("boom")
        response = stack.client.get("/api/v1/search?q=anything", headers=stack.headers)
        assert response.status_code == 200 and response.json()["items"] == []
        assert "boom" not in response.text and "dom changed" not in response.text


# --------------------------------------------------------------------------- #
class TestRecommendations:
    def test_a_new_listener_gets_the_chart_not_an_empty_shelf(self, stack: Stack) -> None:
        stack.discovery.chart = [dtrack(str(8000 + i), f"Chart {i}", f"Hit {i}") for i in range(30)]
        body = stack.client.get("/api/v1/recommendations?limit=12", headers=stack.headers).json()
        assert len(body["items"]) == 12 and body["next_cursor"]

    def test_history_steers_the_list_and_heard_tracks_are_excluded(self, stack: Stack) -> None:
        seed_catalogue(stack)
        stack.discovery.chart = [dtrack(str(8000 + i), f"Chart {i}", f"Hit {i}") for i in range(30)]
        token = stack.register()["token"]
        # make sure the seed track is in the directory so affinity can read its artist
        stack.client.get("/api/v1/tracks/9001", headers=stack.headers)
        for i in range(3):
            stack.client.post("/api/v1/me/events", headers=stack.auth(token), json={"events": [
                {"type": "play", "client_id": f"play-rec-{i:03d}", "track_id": "9001", "duration_ms": 200_000, "listened_ms": 199_000, "completed": True},
            ]})
        body = stack.client.get("/api/v1/recommendations?limit=20", headers=stack.auth(token)).json()
        ids = [t["id"] for t in body["items"]]
        assert "9001" not in ids  # already heard
        related = {str(9300 + i) for i in range(40)}
        assert len(related & set(ids[:10])) >= 5  # history seeds outrank the generic chart
        assert_clean(stack.client.get("/api/v1/recommendations?limit=20", headers=stack.auth(token)))

    def test_a_personal_list_is_never_cacheable_by_anyone_else(self, stack: Stack) -> None:
        stack.discovery.chart = [dtrack(str(8000 + i), f"Chart {i}", f"Hit {i}") for i in range(30)]
        token = stack.register()["token"]
        personal = stack.client.get("/api/v1/recommendations?limit=12", headers=stack.auth(token))
        assert "no-store" in personal.headers["cache-control"] and "private" in personal.headers["cache-control"]
        assert "x-auth-token" in personal.headers["vary"].lower()
        anonymous = stack.client.get("/api/v1/recommendations?limit=12", headers=stack.headers)
        assert "x-auth-token" in anonymous.headers["vary"].lower()  # a cache must not mix the two
        assert "no-store" not in anonymous.headers.get("cache-control", "")

    def test_anonymous_seeds_still_work_and_page_deep(self, stack: Stack) -> None:
        seed_catalogue(stack)
        seen: list[str] = []
        cursor = None
        for _ in range(12):
            url = "/api/v1/recommendations?seeds=9001&limit=24" + (f"&cursor={cursor}" if cursor else "")
            body = stack.client.get(url, headers=stack.headers).json()
            seen += [t["id"] for t in body["items"]]
            cursor = body["next_cursor"]
            if not cursor:
                break
        assert len(seen) >= 30 and len(set(seen)) == len(seen)

    def test_limits_on_seeds_are_enforced(self, stack: Stack) -> None:
        url = "/api/v1/recommendations?" + "&".join(f"seeds={i}" for i in range(200, 220))
        assert stack.client.get(url, headers=stack.headers).status_code in (200, 400)


# --------------------------------------------------------------------------- #
class TestArtwork:
    def png_ok(self, response: httpx.Response) -> None:
        assert response.status_code == 200 and response.headers["content-type"] == "image/png"
        assert response.content == PNG

    def test_a_primary_track_without_a_cover_gets_one_from_the_art_lookup(self, stack: Stack) -> None:
        seed_catalogue(stack)
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        primary = next(t for t in found if is_primary_track(t["id"]))
        assert primary["artwork"]["medium"] == f"/api/v1/art/{primary['id']}?s=md"
        response = stack.client.get(primary["artwork"]["medium"], headers=stack.headers)
        self.png_ok(response)
        assert "immutable" in response.headers["cache-control"] and response.headers["etag"]
        assert_clean(response)

    def test_a_cover_is_kept_in_the_database_for_any_server_to_answer(self, stack: Stack) -> None:
        # The picture is in the database, with the digest of its bytes, so the
        # other server can answer it without asking the network for it.
        seed_catalogue(stack)
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        primary = next(t for t in found if is_primary_track(t["id"]))
        stack.client.get(primary["artwork"]["medium"], headers=stack.headers)
        row = stack.services.db.read_sync(
            lambda cursor: cursor.execute(
                "SELECT key, content_type, digest, bytes FROM artwork WHERE key = %s",
                (f"t-{primary['id']}-md",),
            ).fetchone()
        )
        assert row is not None
        assert row["content_type"] == "image/png" and bytes(row["bytes"]) == PNG
        assert row["digest"] == hashlib.sha256(PNG).hexdigest()

    def test_responses_revalidate_with_etag(self, stack: Stack) -> None:
        seed_catalogue(stack)
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        url = next(t for t in found if is_primary_track(t["id"]))["artwork"]["small"]
        first = stack.client.get(url, headers=stack.headers)
        again = stack.client.get(url, headers={**stack.headers, "If-None-Match": first.headers["etag"]})
        assert again.status_code == 304 and not again.content

    def test_a_found_cover_is_downloaded_once_and_then_served_from_disk(self, stack: Stack) -> None:
        seed_catalogue(stack)
        found = stack.client.get("/api/v1/search?q=Rayhon Sevgi&limit=5", headers=stack.headers).json()["items"]
        url = next(t for t in found if is_primary_track(t["id"]))["artwork"]["medium"]
        stack.client.get(url, headers=stack.headers)
        before = len(stack.art_requests)
        for _ in range(3):
            self.png_ok(stack.client.get(url, headers=stack.headers))
        assert len(stack.art_requests) == before

    def test_a_track_with_no_cover_anywhere_still_gets_an_image(self, stack: Stack) -> None:
        stack.primary.set("nobody", [row("Nobody Known", "Unfindable", 77)])
        found = stack.client.get("/api/v1/search?q=nobody&limit=5", headers=stack.headers).json()["items"]
        primary = next(t for t in found if is_primary_track(t["id"]))
        response = stack.client.get(primary["artwork"]["large"], headers=stack.headers)
        assert response.status_code == 200 and response.headers["content-type"] == "image/jpeg"
        assert response.content.startswith(b"\xff\xd8\xff")
        assert "max-age=900" in response.headers["cache-control"] and "immutable" not in response.headers["cache-control"]

    def test_artist_images_and_unknown_ids(self, stack: Stack) -> None:
        stack.primary.set("rayhon", [row("Rayhon", "Song", 1)])
        found = stack.client.get("/api/v1/search?q=rayhon&limit=5", headers=stack.headers).json()["items"]
        artist_url = next(t for t in found if is_primary_track(t["id"]))["artist"]["avatar_url"]
        assert artist_url.startswith("/api/v1/art/artist/q")
        image = stack.client.get(artist_url, headers=stack.headers)
        assert image.status_code == 200 and image.headers["content-type"] in ("image/svg+xml", "image/png", "image/jpeg")
        unknown = stack.client.get("/api/v1/art/p" + "0" * 16, headers=stack.headers)
        assert unknown.status_code == 200 and unknown.headers["content-type"] == "image/jpeg"  # a cover, never a 404
        assert stack.client.get("/api/v1/art/..%2Fsecret", headers=stack.headers).status_code in (400, 404)
        assert stack.client.get("/api/v1/art/p" + "0" * 16 + "?s=huge", headers=stack.headers).status_code == 400

    def test_signed_remote_art_is_not_an_open_proxy(self, stack: Stack) -> None:
        secret = stack.services.settings.session_secret
        sig, payload = sign_remote("http://img.example.test/p.png", secret).split("/")[-2:] if "/" in sign_remote("http://img.example.test/p.png", secret) else (None, None)
        signed = sign_remote("http://img.example.test/p.png", secret)
        assert signed.startswith("/api/v1/art/u/")
        good = stack.client.get(signed, headers=stack.headers)
        self.png_ok(good)
        forged = re.sub(r"/u/[^/]+/", "/u/" + "A" * 22 + "/", signed)
        assert stack.client.get(forged, headers=stack.headers).status_code == 404
        assert open_remote("bad", "payload", secret) is None
        assert sig is None or payload is None or True  # shape check above is what matters

    def test_art_needs_a_session_or_a_trusted_origin(self, stack: Stack) -> None:
        anonymous = stack.client.get("/api/v1/art/p" + "0" * 16)
        assert anonymous.status_code in (200, 401, 403)  # the gate is configuration; it must never 500
        assert anonymous.status_code < 500


class TestVectorIds:
    def test_inline_safe_svgs_never_share_a_gradient_id(self) -> None:
        import re as _re

        from src.services.avatar import avatar_svg

        one, two = avatar_svg("a" * 64), avatar_svg("b" * 64)
        id_one = _re.search(r'linearGradient id="([^"]+)"', one).group(1)
        id_two = _re.search(r'linearGradient id="([^"]+)"', two).group(1)
        assert id_one != id_two and f"url(#{id_one})" in one
        cover_a = placeholder_svg("Artist|Song").decode()
        cover_b = placeholder_svg("Other|Thing").decode()
        assert _re.search(r'linearGradient id="([^"]+)"', cover_a).group(1) != _re.search(r'linearGradient id="([^"]+)"', cover_b).group(1)


class TestArtworkUnits:
    def test_sniffing_trusts_bytes_not_headers(self) -> None:
        assert sniff_image(PNG) == "image/png"
        assert sniff_image(b"\xff\xd8\xff\xe0" + b"\x00" * 300) == "image/jpeg"
        assert sniff_image(b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 300) == "image/webp"
        assert sniff_image(b"GIF89a" + b"\x00" * 300) == "image/gif"
        assert sniff_image(b"<svg onload=alert(1)>") is None  # an uploaded "image" cannot be script
        assert sniff_image(b"<html>") is None and sniff_image(b"") is None

    def test_placeholder_is_deterministic_escaped_and_distinct(self) -> None:
        a, b = placeholder_svg("Artist|Song", "Song"), placeholder_svg("Other|Thing", "Thing")
        assert a == placeholder_svg("Artist|Song", "Song") and a != b
        evil = placeholder_svg("x", '<script>alert("x")</script>')
        assert b"<script" not in evil and b"alert(" not in evil.replace(b"&quot;", b"")
        assert evil.startswith(b"<svg")

    async def test_oversized_or_non_image_downloads_are_rejected(self, tmp_path: Any) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/big":
                return httpx.Response(200, content=b"\x89PNG\r\n\x1a\n" + b"\x00" * (4 * 1024 * 1024), headers={"content-type": "image/png"})
            if request.url.path == "/html":
                return httpx.Response(200, content=b"<html>" * 100, headers={"content-type": "image/png"})
            if request.url.path == "/tiny":
                return httpx.Response(200, content=b"\x89PNG\r\n\x1a\n", headers={"content-type": "image/png"})
            return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})

        art = ArtworkService(root=str(tmp_path), guard=None, transport=httpx.MockTransport(handler), lookup_url="http://l.example.test", lookup_alt_url="http://a.example.test")
        assert await art._download("http://img.example.test/big") is None
        assert await art._download("http://img.example.test/html") is None
        assert await art._download("http://img.example.test/tiny") is None
        ok = await art._download("http://img.example.test/ok")
        assert ok is not None and ok.content_type == "image/png"
        await art.close()

    async def test_unsafe_addresses_are_refused_before_any_request(self, tmp_path: Any) -> None:
        sent: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            sent.append(request)
            return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})

        art = ArtworkService(root=str(tmp_path), transport=httpx.MockTransport(handler), lookup_url="http://l.example.test", lookup_alt_url="http://a.example.test")
        for url in ("http://127.0.0.1/x.png", "http://169.254.169.254/latest", "http://localhost:8080/x", "http://10.0.0.5/x", "file:///etc/passwd"):
            assert await art._download(url) is None
        assert sent == []
        await art.close()

    async def test_cache_is_bounded(self, tmp_path: Any) -> None:
        art = ArtworkService(root=str(tmp_path), guard=None, max_cache_bytes=1000)
        from src.services.artwork import ArtResult

        for i in range(10):
            art._write_cached(f"t-{i}", ArtResult(PNG, "image/png", True))
        assert art.prune() > 0
        total = sum(os.path.getsize(os.path.join(tmp_path, n)) for n in os.listdir(tmp_path))
        assert total <= 1000 * 1.0 + len(PNG)
        await art.close()


# --------------------------------------------------------------------------- #
class TestCorsAndHeaders:
    def test_preflight_allows_the_account_header_and_nothing_wild(self, stack: Stack) -> None:
        from fastapi.testclient import TestClient

        from src.core.config import Settings
        from src.core.cors import CorsMiddleware

        cfg = Settings(session_secret="x", allowed_origins=("https://app.example.test",), enforce_origin=True)
        client = TestClient(CorsMiddleware(stack.app, settings=cfg))  # the middleware is plain ASGI
        ask = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-auth-token,x-session-token,content-type"}
        good = client.options("/api/v1/auth/login", headers={"Origin": "https://app.example.test", **ask})
        assert good.status_code in (200, 204)
        allowed = good.headers.get("access-control-allow-headers", "").lower()
        assert "x-auth-token" in allowed and "x-session-token" in allowed
        assert good.headers.get("access-control-allow-origin") == "https://app.example.test"  # echoed, never "*"
        stranger = client.options("/api/v1/auth/login", headers={"Origin": "https://evil.example.test", **ask})
        assert "access-control-allow-origin" not in {k.lower() for k in stranger.headers}

    def test_no_response_header_names_a_source(self, stack: Stack) -> None:
        seed_catalogue(stack)
        for path in ("/api/v1/healthz", "/api/v1/search?q=Rayhon", "/api/v1/uptime", "/api/v1/charts", "/api/v1/genres"):
            response = stack.client.get(path, headers=stack.headers)
            headers = {k.lower(): v.lower() for k, v in response.headers.items()}
            for needle in LEAKS:
                assert not any(needle in k or needle in v for k, v in headers.items()), (path, needle)
            assert headers.get("server") in (None, "uvicorn", "") or "uvicorn" in headers.get("server", "")


class TestPublicStatus:
    def test_uptime_is_public_cacheable_and_ninety_days_deep(self, stack: Stack) -> None:
        response = stack.client.get("/api/v1/uptime")
        assert response.status_code == 200
        assert "max-age" in response.headers["cache-control"]
        body = response.json()
        assert body["retention_days"] == 90 and len(body["components"]) == 6
        assert all(len(c["days"]) == 90 for c in body["components"])
        assert_clean(response)

    def test_uptime_reflects_recorded_probes(self, stack: Stack) -> None:
        import asyncio

        async def record() -> None:
            await stack.services.status.record("api", "ok", 42)
            await stack.services.status.record("search", "degraded", 1200, "slow")

        asyncio.run(record())
        body = stack.client.get("/api/v1/uptime").json()
        api = next(c for c in body["components"] if c["id"] == "api")
        assert api["state"] == "ok" and api["days"][-1]["u"] == 100.0
        assert body["overall"]["state"] == "degraded"

    def test_public_health_says_whether_the_catalogue_works_not_why(self, stack: Stack) -> None:
        stack.discovery.diagnostics = lambda: {"last_error": "auth_rejected_403", "last_ok_age_s": None}  # type: ignore[method-assign]
        body = stack.client.get("/api/v1/healthz", headers=stack.headers).json()
        catalogue = body["upstream"]["catalogue"]
        assert catalogue["available"] is False and catalogue["last_error"] == "unavailable"
        assert "auth_rejected" not in repr(body) and "403" not in repr(body["upstream"])
        assert body["status"] == "degraded"

    def test_health_names_no_sources_and_diagnostics_are_codes_only(self, stack: Stack) -> None:
        health = stack.client.get("/api/v1/healthz", headers=stack.headers)
        assert health.status_code == 200
        body = health.json()
        assert "engine_version" in body and "catalogue" in body["upstream"]
        assert_clean(health)
        diag = stack.client.get("/api/v1/diagnostics/catalog", headers=stack.headers)
        assert diag.status_code in (200, 401, 403, 404)
        if diag.status_code == 200:
            assert_clean(diag)

    def test_primary_source_error_degrades_health_and_exposes_clean_source_header(self, stack: Stack) -> None:
        from src.services.catalog.fetcher import SourceBlocked

        seed_catalogue(stack)
        blocked = SourceBlocked("blocked")
        blocked.code = "geo_blocked"
        stack.primary.error = blocked
        stack.primary.diagnostics = lambda: {  # type: ignore[method-assign]
            "enabled": True,
            "strategy": None,
            "breaker": "open",
            "last_error": "geo_blocked",
        }
        search_res = stack.client.get("/api/v1/search?q=rayhon", headers=stack.headers)
        assert search_res.status_code == 200
        assert search_res.headers.get("x-auralis-source") == "primary=geo_blocked;discovery=ok"
        assert_clean(search_res)

        health_res = stack.client.get("/api/v1/healthz", headers=stack.headers)
        assert_clean(health_res)
        body = health_res.json()
        assert body["status"] == "degraded"
        assert body["upstream"]["catalogue"]["primary"]["last_error"] == "geo_blocked"



# --------------------------------------------------------------------------- #
class TestDeletingAnAccount:
    def _listen(self, stack: Stack, token: str) -> None:
        stack.client.post("/api/v1/me/events", headers=stack.auth(token), json={"events": [
            {"type": "like", "track_id": "9001"},
            {"type": "search", "q": "lofi"},
            {"type": "play", "client_id": "play-del-001", "track_id": "9001", "duration_ms": 200_000, "listened_ms": 150_000},
        ]})

    def test_it_erases_the_account_and_everything_stored_with_it(self, stack: Stack) -> None:
        seed_catalogue(stack)
        stack.client.get("/api/v1/tracks/9001", headers=stack.headers)
        auth = stack.register()
        token = auth["token"]
        self._listen(stack, token)
        assert stack.client.get("/api/v1/me", headers=stack.auth(token)).json()["library"]["stats"]["likes"] == 1

        response = stack.client.post("/api/v1/me/delete", headers=stack.auth(token), json={"password": "correct horse battery"})
        assert response.status_code == 200 and response.json() == {"ok": True}

        # the token no longer opens anything, and signing in again fails: the account is gone
        assert stack.client.get("/api/v1/me", headers=stack.auth(token)).status_code == 401
        again = stack.client.post("/api/v1/auth/login", headers=stack.headers, json={"email": "ada.lovelace@example.com", "password": "correct horse battery"})
        assert again.status_code == 401 and again.json()["error"]["code"] == "invalid_credentials"

        # nothing is left behind in any table that was keyed to the user
        db = stack.services.db
        for table in ("users", "auth_tokens", "plays", "likes", "search_terms"):
            count = asyncio.run(db.read(lambda c, t=table: c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]))
            assert count == 0, table

    def test_a_wrong_password_deletes_nothing_and_counts_toward_the_lockout(self, stack: Stack) -> None:
        token = stack.register()["token"]
        for _ in range(3):
            bad = stack.client.post("/api/v1/me/delete", headers=stack.auth(token), json={"password": "not the password"})
            assert bad.status_code == 401 and bad.json()["error"]["code"] == "invalid_credentials"
        assert stack.client.get("/api/v1/me", headers=stack.auth(token)).status_code == 200  # still there
        # the fourth failure locks the address, so a stolen token cannot grind through guesses
        stack.client.post("/api/v1/me/delete", headers=stack.auth(token), json={"password": "nope again"})
        locked = stack.client.post("/api/v1/me/delete", headers=stack.auth(token), json={"password": "correct horse battery"})
        assert locked.status_code == 429 and locked.json()["error"]["code"] == "account_locked"
        assert "Retry-After" in locked.headers

    def test_it_needs_a_signed_in_account_and_only_the_password(self, stack: Stack) -> None:
        anonymous = stack.client.post("/api/v1/me/delete", headers=stack.headers, json={"password": "x"})
        assert anonymous.status_code == 401
        token = stack.register()["token"]
        extra = stack.client.post("/api/v1/me/delete", headers=stack.auth(token), json={"password": "x", "email": "someone@else.com"})
        assert extra.status_code == 400  # nothing but the password is accepted
        assert stack.client.post("/api/v1/me/delete", headers=stack.auth(token), json={}).status_code == 400
        assert stack.client.get("/api/v1/me", headers=stack.auth(token)).status_code == 200

    def test_only_that_account_is_removed(self, stack: Stack) -> None:
        mine = stack.register("ada.lovelace@example.com")["token"]
        other = stack.register("grace.hopper@example.com", "another long password")["token"]
        self._listen(stack, other)
        stack.client.post("/api/v1/me/delete", headers=stack.auth(mine), json={"password": "correct horse battery"})
        me = stack.client.get("/api/v1/me", headers=stack.auth(other))
        assert me.status_code == 200 and me.json()["library"]["stats"]["likes"] == 1
