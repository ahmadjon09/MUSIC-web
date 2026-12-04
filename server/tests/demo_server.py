"""A populated, playable copy of the API for UI work and browser tests.

Development tool only (it lives under ``tests/`` so the Space deploy leaves it out).

It runs everything real: the routers, the database, the account service, the
catalogue merge and ranking, the artwork service and the audio cache with its
MP3 validation. Only the two upstreams are replaced:

* a generated catalogue stands in for the sources (96 tracks, 16 artists, every
  genre the app knows, plus a second "discovery" catalogue and playlists);
* every track, from either source, is a short synthesized MP3, so playback, seeking, the
  end of a track and the queue all behave exactly as they do with real files.

The 90-day status history is back-filled with a plausible record (a rough patch in
search, one outage in discovery) so the status page has something to show.

Run from ``server/`` with the venv active (``pip install lameenc`` once):

    PORT=7861 python -m tests.demo_server

Accounts live in memory and vanish on restart, which is what a browser test wants.
"""

from __future__ import annotations

import asyncio
import contextlib
import math
import os
import random
import re
import struct
import tempfile
import time
import zlib
from typing import Any, AsyncIterator

import httpx
import uvicorn
from fastapi import FastAPI

os.environ.setdefault("SESSION_SECRET", "demo-secret")
os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("LOG_JSON", "false")

from src.api import deps, routes_account, routes_art, routes_catalog, routes_media, routes_system, routes_admin, routes_seo  # noqa: E402
from src.core.config import Settings  # noqa: E402
from src.core.pg import Database  # noqa: E402
from src.core.errors import NotFound, register_error_handlers  # noqa: E402
from src.services.accounts import AccountService  # noqa: E402
from src.services.artwork import ArtworkService  # noqa: E402
from src.services.audio import AudioCache  # noqa: E402
from src.services.catalog.catalog import Catalog  # noqa: E402
from src.services.catalog.directory import TrackDirectory  # noqa: E402
from src.services.catalog.recommend import Recommender  # noqa: E402
from src.services.status_store import COMPONENTS, StatusStore  # noqa: E402

from .fakes import FakeDiscoveryClient, FakePrimary, dtrack, row  # noqa: E402

# --------------------------------------------------------------------------- #
# the generated catalogue
# --------------------------------------------------------------------------- #
ARTISTS: list[tuple[str, str]] = [
    ("Rayhon", "R&B"), ("Kairo Wave", "Electronic"), ("Sunset Atlas", "Chill"), ("Dilshod Beats", "Hip-hop"),
    ("Mira Solis", "Ambient"), ("Orbit Cartel", "Drum & Bass"), ("Lumen Drive", "Synthwave"), ("Paper Tigers", "Rock"),
    ("Sevinch", "Jazz"), ("Neon Harbor", "House"), ("Quiet Orchard", "Lo-fi"), ("Nilufar Aurora", "Pop"),
    ("Tashkent Nights", "Techno"), ("Velvet Static", "Electronic"), ("Amir and the Dunes", "Soul"), ("Zarina", "Pop"),
]
TITLES = [
    "Sevgi", "Midnight Bazaar", "Golden Hour", "Paper Boats", "Slow Orbit", "Northern Lights", "Saffron Rain",
    "Glass Garden", "Tidal", "After Rain", "Blue Hour", "Wild Silk", "Low Sun", "Static Bloom", "Night Train",
    "Honey Dial", "Cold Coffee", "Satellite", "Lantern Road", "Hush", "Afterglow", "Desert Radio", "Velvet",
    "Orchard", "Moth to Lamp", "Skyline", "Quiet Riot", "Silk Road", "Neon Dust", "Ocean Floor", "Daybreak",
    "Mirage", "Winter Sun", "Paper Moon", "Echoes", "Clockwork", "Carousel", "Marigold", "Harbor Lights", "Ember",
]
GENRE_OF = dict(ARTISTS)


class Entry:
    def __init__(self, n: int, artist: str, title: str, genre: str, seconds: int) -> None:
        self.n, self.artist, self.title, self.genre, self.seconds = n, artist, title, genre, seconds
        squashed = re.sub(r"\W", "", genre.casefold())  # "lofi" must find "Lo-fi", "dnb" style queries too
        self.haystack = f"{artist} {title} {genre} {squashed}".casefold()

    def matches(self, tokens: list[str]) -> bool:
        return all(token in self.haystack for token in tokens)


def build_catalogue() -> list[Entry]:
    entries: list[Entry] = []
    n = 1
    for i, (artist, genre) in enumerate(ARTISTS):
        for j in range(6):
            title = "Sevgi" if (i, j) == (0, 0) else TITLES[(i * 7 + j * 5) % len(TITLES)]
            entries.append(Entry(n, artist, title, genre, 38 + (i * 13 + j * 7) % 25))
            n += 1
    return entries


CATALOGUE = build_catalogue()
BY_N = {e.n: e for e in CATALOGUE}

# A second catalogue behind the "discovery" side, with numeric ids, so merged lists
# really are a mix of two sources.
DISCOVERY_ARTISTS = [
    ("Lofi Bakery", "Lo-fi"), ("Basement Tapes", "Rock"), ("Hazel Frequency", "Electronic"), ("Cassette Sky", "Chill"),
    ("The Marmalade Club", "Jazz"), ("Pulse Atelier", "House"), ("Dusk Chorus", "Ambient"), ("Rush Hour Choir", "Hip-hop"),
]


def discovery_tracks() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for i, (artist, genre) in enumerate(DISCOVERY_ARTISTS):
        for j in range(5):
            title = TITLES[(i * 11 + j * 3 + 4) % len(TITLES)]
            track = dtrack(
                str(7000 + i * 10 + j), artist, title, artist_id=str(500 + i), likes=40 + i * 9 + j * 5,
                genre=genre, duration_ms=(40 + (i * 5 + j * 3) % 20) * 1000, playback_count=2000 + i * 713 + j * 97,
            )
            track["tags"] = [genre.lower().replace(" ", "-"), "demo"]
            out.append(track)
    return out


DISCOVERY = discovery_tracks()


# --------------------------------------------------------------------------- #
# synthesized audio
# --------------------------------------------------------------------------- #
_SCALE = [0, 2, 4, 7, 9, 12, 14, 16]  # a major pentatonic ladder
_MP3_CACHE: dict[tuple[int, int], bytes] = {}


def tone_mp3(seed: int, seconds: int) -> bytes:
    """A pleasant little arpeggio, different per seed, as real MP3 bytes."""
    key = (seed, seconds)
    if key in _MP3_CACHE:
        return _MP3_CACHE[key]
    import lameenc  # dev-only dependency: pip install lameenc

    rate = 22050
    rng = random.Random(seed)
    root = 196.0 * 2 ** (rng.choice([0, 2, 3, 5, 7]) / 12)
    step = rng.choice([0.25, 0.3, 0.375])
    samples = bytearray()
    t = 0.0
    note_len = int(rate * step)
    notes = int(seconds / step) + 1
    pattern = [rng.choice(_SCALE) for _ in range(8)]
    for k in range(notes):
        freq = root * 2 ** (pattern[k % 8] / 12)
        for i in range(note_len):
            env = math.exp(-3.2 * i / note_len)
            wave = math.sin(2 * math.pi * freq * i / rate) + 0.25 * math.sin(4 * math.pi * freq * i / rate)
            samples += struct.pack("<h", int(9000 * env * wave))
        t += step
    pcm = bytes(samples[: rate * seconds * 2])
    encoder = lameenc.Encoder()
    encoder.set_bit_rate(48)
    encoder.set_in_sample_rate(rate)
    encoder.set_channels(1)
    encoder.set_quality(7)
    data = bytes(encoder.encode(pcm) + encoder.flush())
    _MP3_CACHE[key] = data
    return data


class _Stream:
    """The slice of an httpx response the audio cache reads."""

    status_code = 200

    def __init__(self, body: bytes) -> None:
        self._body = body
        self.headers = {"content-type": "audio/mpeg", "content-length": str(len(body))}

    async def aiter_bytes(self, chunk: int = 65536) -> AsyncIterator[bytes]:
        for start in range(0, len(self._body), chunk):
            yield self._body[start : start + chunk]
            await asyncio.sleep(0)


# --------------------------------------------------------------------------- #
# the two replaced upstreams
# --------------------------------------------------------------------------- #
def _tokens(query: str) -> list[str]:
    return [t for t in re.split(r"\W+", query.casefold()) if t]


class DemoPrimary(FakePrimary):
    # The origin the stored audio addresses belong to. The catalogue only hands
    # a track's own audio to the primary source when the address belongs to it,
    # and every address here is on this origin: without it the demo would try to
    # download from the network and every track would fail to play.
    origin = "https://media.example.test"

    async def search(self, query: str, *, fresh: bool = False) -> list[Any]:
        self.searches.append(query)
        tokens = _tokens(query)
        hits = [e for e in CATALOGUE if e.matches(tokens)] if tokens else []
        return [row(e.artist, e.title, e.n, seconds=e.seconds) for e in hits[:40]]

    async def page(self, path: str, *, fresh: bool = False) -> list[Any]:
        match = re.search(r"/artist/\d+-([a-z0-9-]+)/", path)
        if not match:
            return []
        slug = match.group(1)
        return [row(e.artist, e.title, e.n, seconds=e.seconds) for e in CATALOGUE if e.artist.lower().replace(" ", "-") == slug]

    @contextlib.asynccontextmanager
    async def open_audio(self, url: str, start: int = 0) -> AsyncIterator[Any]:
        found = re.search(r"/f/(\d+)/", url)
        entry = BY_N.get(int(found.group(1))) if found else None
        seconds = entry.seconds if entry else 45
        yield _Stream(tone_mp3(int(found.group(1)) if found else 1, seconds))


class DemoDiscovery(FakeDiscoveryClient):
    def __init__(self) -> None:
        super().__init__()
        self.tracks = {t["id"]: t for t in DISCOVERY}
        self.chart = sorted(DISCOVERY, key=lambda t: -t["playback_count"])
        for t in DISCOVERY:
            self.artist_data.setdefault(t["artist"]["id"], []).append(t)
        self.playlists = {
            "9001": self._playlist("9001", "Evening Drive", "Lumen Drive", [t for t in DISCOVERY if t["genre"] in ("Chill", "Electronic")][:8]),
            "9002": self._playlist("9002", "Rainy Day Focus", "Quiet Orchard", [t for t in DISCOVERY if t["genre"] in ("Lo-fi", "Ambient", "Jazz")][:8]),
        }

    @staticmethod
    def _playlist(pid: str, title: str, curator: str, tracks: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "id": pid, "title": title, "artist": {"id": "9", "username": curator, "permalink": curator.lower().replace(" ", "-"), "avatar_url": None, "verified": False},
            "artwork": f"https://img.example.test/playlist/{pid}.jpg", "track_count": len(tracks),
            "duration_ms": sum(t["duration_ms"] for t in tracks), "created_at": "2024-03-01T00:00:00Z",
            "description": "A hand-picked mix.", "genre": None, "likes_count": 120, "reposts_count": 4, "is_album": False,
            "permalink_url": "", "tracks": tracks,
        }

    async def search_tracks(self, query: str, *, limit: int = 30, offset: int = 0):
        self._fail()
        tokens = _tokens(query)
        items = [t for t in DISCOVERY if all(tok in f"{t['artist']['username']} {t['title']} {t['genre']}".casefold() for tok in tokens)] if tokens else []
        page, cursor = self._page(items, limit, offset)
        return page, cursor, len(items)

    async def search_playlists(self, query: str, *, limit: int = 30, offset: int = 0):
        self._fail()
        tokens = _tokens(query)
        items = [p for p in self.playlists.values() if all(tok in p["title"].casefold() or tok in p["artist"]["username"].casefold() for tok in tokens)] if tokens else []
        # Playlist search results carry no member list.
        return [{k: v for k, v in p.items() if k != "tracks"} for p in items[offset : offset + limit]], None, len(items)

    async def related(self, track_id: str, *, limit: int = 12, offset: int = 0):
        self._fail()
        seed = zlib.crc32(track_id.encode())
        pool = list(DISCOVERY)
        random.Random(seed).shuffle(pool)
        return self._page([t for t in pool if t["id"] != track_id], limit, offset)

    async def get_artist(self, artist_id: str) -> dict[str, Any]:
        for i, (name, _genre) in enumerate(DISCOVERY_ARTISTS):
            if str(500 + i) == artist_id:
                return {
                    "id": artist_id, "username": name, "permalink": name.lower().replace(" ", "-"), "avatar_url": None, "banner_url": None,
                    "bio": f"{name} makes music for long evenings.", "followers_count": 1200 + i * 310, "followings_count": 12,
                    "track_count": 5, "playlist_count": 1, "likes_count": 900, "reposts_count": 40, "verified": i % 3 == 0,
                    "city": "Tashkent", "country_code": "UZ", "created_at": "2022-05-01T00:00:00Z", "permalink_url": "",
                }
        raise NotFound("Artist not found.")


class DemoCatalog(Catalog):
    """The real catalogue, except that a discovery track plays from the same generated audio.

    The real route remuxes a streaming playlist with ffmpeg, which needs the network; that
    route is covered by the unit tests. Without this, every track from the second source
    (charts, "more like this", what autoplay continues with) answers 502 here, and a demo
    in which half of the catalogue cannot be played is no demo."""

    async def _ensure_discovery_audio(self, audio: AudioCache, cache_id: str, discovery_id: str) -> Any:
        seed = zlib.crc32(discovery_id.encode()) % 100_000

        @contextlib.asynccontextmanager
        async def open_stream(start: int = 0) -> AsyncIterator[Any]:
            yield _Stream(tone_mp3(seed, 45))

        return await audio.ensure_direct(cache_id, open_stream, 45_000)


class DemoLyrics:
    LINES = ["Lights are low across the city", "A slow song on the radio", "Nobody's counting the hours", "We could stay here until morning",
             "Carry me home, carry me slow", "Every window warm and gold", "Hold the chorus one more time", "Let the quiet sing along",
             "Streets are empty, hearts are full", "The night belongs to us", "Fade out gently, don't say goodbye", "We'll find the melody again"]

    async def get(self, track_id: str, **kwargs: Any) -> dict[str, Any]:
        title = str(kwargs.get("title") or "this song")
        lines = [{"t": 0.0, "text": f"♪  {title}  ♪"}] + [{"t": 4.0 + i * 4.0, "text": text} for i, text in enumerate(self.LINES)]
        return {"type": "synced", "lines": lines, "source": "demo", "plain": None, "instrumental": False}

    async def close(self) -> None:
        return None


class DemoRecognizer:
    """Matches any clip of a few seconds to the first catalogue track; tiny clips miss."""

    async def identify(self, payload: bytes, content_type: str) -> dict[str, Any]:
        await asyncio.sleep(1.1)
        if len(payload) < 4000:
            return {"matched": False, "elapsed_ms": 1100}
        first = CATALOGUE[0]
        return {
            "matched": True, "elapsed_ms": 1100,
            "result": {"title": first.title, "artist": first.artist, "cover_url": None, "background_url": None, "key": "demo-1",
                       "album": "Golden Hour", "released": "2024", "genre": first.genre},
        }


# --------------------------------------------------------------------------- #
# status history
# --------------------------------------------------------------------------- #
async def backfill_status(store: StatusStore) -> None:
    """90 days of plausible probes, then a healthy present."""
    rng = random.Random(11)
    now = time.time()
    base_ms = {"api": 38, "search": 420, "playback": 260, "discovery": 510, "artwork": 150, "accounts": 55}
    for component in COMPONENTS:
        for day in range(90, -1, -1):
            per_day = 48 if day <= 2 else 8
            for k in range(per_day):
                at = now - day * 86400 + (k + 0.5) * 86400 / per_day - (0 if day else 0)
                if at > now - 30:
                    continue
                state, code = "ok", ""
                if component.id == "search" and 21 <= day <= 23 and k % 3 == 0:
                    state, code = "degraded", "slow"
                if component.id == "discovery" and day == 41 and 2 <= k <= 6:
                    state, code = "down", "unavailable"
                if component.id == "playback" and day == 9 and k in (3, 4):
                    state, code = "degraded", "slow"
                latency = base_ms[component.id] * (0.8 + 0.5 * rng.random()) * (3 if state != "ok" else 1)
                await store.record(component.id, state, latency, code, at=at)


# --------------------------------------------------------------------------- #
# assembly
# --------------------------------------------------------------------------- #
def _database_url(root: str) -> str:
    """Where the demo keeps its data.

    ``DATABASE_URL`` wins. Otherwise the bundled PostgreSQL is started for the
    lifetime of the demo, so the browser suites exercise the real database.
    """
    configured = os.environ.get("DATABASE_URL", "").strip()
    if configured:
        return configured
    import pgserver

    server = pgserver.get_server(os.path.join(root, "postgres"))
    server.psql("CREATE DATABASE auralis_demo;")
    return server.get_uri("auralis_demo")


def build_app() -> FastAPI:
    root = tempfile.mkdtemp(prefix="auralis-demo-")
    cfg = Settings(
        session_secret=os.environ["SESSION_SECRET"], environment="test", enforce_origin=False, require_session=True,
        audio_cache_dir=os.path.join(root, "audio"), data_dir=os.path.join(root, "data"),
        rate_recognize=100, rate_search=10000, rate_stream=10000, rate_ip=10000, rate_session=10000, rate_auth=1000,
    )
    db = Database(_database_url(root))
    directory = TrackDirectory(db)
    primary, discovery = DemoPrimary(), DemoDiscovery()
    catalog = DemoCatalog(cfg, discovery=discovery, primary=primary, directory=directory)  # type: ignore[arg-type]
    accounts = AccountService(db, cfg)
    # Cover art: no network here, so every cover is the generated placeholder, unique per track.
    artwork = ArtworkService(
        cfg, directory, root=os.path.join(root, "art"), guard=None,
        transport=httpx.MockTransport(lambda request: httpx.Response(404)),
        lookup_url="http://lookup.example.test/search", lookup_alt_url="http://alt.example.test/search",
    )
    status = StatusStore(db, cfg)
    services = deps.Services(
        settings=cfg, discovery=discovery, audio=AudioCache(cfg), lyrics=DemoLyrics(), recognizer=DemoRecognizer(),  # type: ignore[arg-type]
        sessions=deps.SessionStore(cfg), session_limiter=deps.TokenBucketLimiter(10000), ip_limiter=deps.TokenBucketLimiter(10000),
        search_limiter=deps.TokenBucketLimiter(10000), recognize_limiter=deps.TokenBucketLimiter(1000),
        stream_limiter=deps.TokenBucketLimiter(10000), byte_budget=deps.ByteBudget(10**9), stream_concurrency=deps.ConcurrencyGuard(8),
        started_at=time.time(), db=db, directory=directory, primary=primary, catalog=catalog,  # type: ignore[arg-type]
        recommender=Recommender(catalog, accounts), artwork=artwork, accounts=accounts,
        auth_limiter=deps.TokenBucketLimiter(1000), status=status,
    )

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        # Test-only operator setup; this module is excluded from server deployments.
        admin_email = os.environ.get('DEMO_ADMIN_EMAIL')
        admin_password = os.environ.get('DEMO_ADMIN_PASSWORD')
        if admin_email and admin_password:
            admin, _, _ = await accounts.register(admin_email, admin_password, display_name='Demo Operator', terms_accepted=True)
            await db.write(lambda c: c.execute("INSERT INTO account_access(user_id,role,updated_at) VALUES (%s,'admin',%s)", (admin.id, int(time.time()))))
        # On the serving loop, so nothing loop-bound is created on a throwaway one.
        await backfill_status(status)

        async def heartbeat() -> None:
            # Keeps "now" healthy: without fresh probes every component would age into "unknown".
            rng = random.Random(5)
            while True:
                for component in COMPONENTS:
                    await status.record(component.id, "ok", {"api": 38, "search": 420, "playback": 260, "discovery": 510, "artwork": 150, "accounts": 55}[component.id] * (0.8 + 0.5 * rng.random()))
                await asyncio.sleep(20)

        from src.services.admin import Sampler
        sampler = asyncio.create_task(Sampler(services).run())
        beat = asyncio.create_task(heartbeat())
        yield
        sampler.cancel()
        await asyncio.gather(sampler, return_exceptions=True)
        beat.cancel()
        shutdown = getattr(services.audio, "shutdown", None)
        if shutdown is not None:
            await shutdown()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    from src.core.middleware import RequestContextMiddleware
    app.add_middleware(RequestContextMiddleware)
    register_error_handlers(app)
    for router in (routes_system, routes_catalog, routes_media, routes_art, routes_account, routes_admin, routes_seo):
        app.include_router(router.router, prefix="/api/v1")
    app.state.services = services
    return app


def main() -> None:
    port = int(os.environ.get("PORT", "7861"))
    uvicorn.run(build_app(), host="0.0.0.0", port=port, log_level="warning")


if __name__ == "__main__":
    main()
