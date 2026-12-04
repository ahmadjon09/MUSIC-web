"""A full application on fakes: real routers, real database and account service,
real catalogue merge, with the two upstreams and the network replaced.

``stack`` is function-scoped so every test starts from an empty database and empty
caches. The database is a real PostgreSQL (see the ``db`` fixture): the schema, the
transactions and the SQL dialect are part of what is being tested.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

os.environ.setdefault("SESSION_SECRET", "stack-test-secret")
os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("LOG_JSON", "false")
os.environ.setdefault("ENFORCE_ORIGIN", "false")

from src.api import deps, routes_account, routes_art, routes_catalog, routes_media, routes_system, routes_admin, routes_seo  # noqa: E402
from src.core.config import Settings  # noqa: E402
from src.core.pg import Database  # noqa: E402
from src.core.errors import register_error_handlers  # noqa: E402
from src.services.accounts import AccountService  # noqa: E402
from src.services.artwork import ArtworkService  # noqa: E402
from src.services.catalog.catalog import Catalog  # noqa: E402
from src.services.catalog.directory import TrackDirectory  # noqa: E402
from src.services.catalog.recommend import Recommender  # noqa: E402
from src.services.status_store import StatusStore  # noqa: E402

from .fakes import FakeAudio, FakeDiscoveryClient, FakeLyricsService, FakePrimary, FakeRecognizerService  # noqa: E402


@pytest.fixture(scope="session")
def postgres_dsn(tmp_path_factory: pytest.TempPathFactory) -> str:
    """A real PostgreSQL for the whole test session.

    The server is the one bundled with ``pgserver``: no system install, no network,
    and the same database on every machine that runs the suite. One database for the
    session; the ``db`` fixture empties it between cases.
    """
    pgserver = pytest.importorskip("pgserver", reason="pgserver provides the test database")
    data_dir = tmp_path_factory.mktemp("postgres")
    server = pgserver.get_server(data_dir)
    try:
        server.psql("CREATE DATABASE auralis_test;")
        yield server.get_uri("auralis_test")
    finally:
        server.cleanup()


@pytest.fixture
def db(postgres_dsn: str) -> Database:
    """An empty database for one test: the schema is applied, the tables are empty."""
    database = Database(postgres_dsn, min_size=1, max_size=4)
    database.truncate_all()
    try:
        yield database
    finally:
        database.close()

# A 1x1 PNG padded past the 200-byte floor the art service applies to real images.
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c6360f8cfc00000030101001918dd8d0000000049454e44ae426082"
) + b"\x00" * 200


@dataclass
class Stack:
    client: TestClient
    app: FastAPI
    services: deps.Services
    primary: FakePrimary
    discovery: FakeDiscoveryClient
    recognizer: FakeRecognizerService
    art_requests: list[httpx.Request]
    headers: dict[str, str]

    def auth(self, token: str) -> dict[str, str]:
        return {**self.headers, "X-Auth-Token": token}

    def register(self, email: str = "ada.lovelace@example.com", password: str = "correct horse battery") -> dict[str, Any]:
        response = self.client.post("/api/v1/auth/register", json={"email": email, "password": password}, headers=self.headers)
        assert response.status_code == 200, response.text
        return response.json()


def art_handler(requests: list[httpx.Request]) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        host = request.url.host
        if host == "lookup.example.test":
            return httpx.Response(200, json={"data": [{
                "title": "Sevgi", "artist": {"name": "Rayhon"},
                "album": {"cover_small": "http://img.example.test/s.png", "cover_medium": "http://img.example.test/m.png", "cover_big": "http://img.example.test/b.png"},
            }]})
        if host == "img.example.test":
            return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})
        return httpx.Response(404, text="nothing here")

    return handler


@pytest.fixture
def stack(tmp_path: Any, db: Database) -> Stack:
    cfg = Settings(
        session_secret="stack-test-secret",
        environment="test",
        enforce_origin=False,
        require_session=True,
        audio_cache_dir=str(tmp_path / "audio"),
        data_dir=str(tmp_path / "data"),
        rate_recognize=100, rate_search=10000, rate_stream=10000, rate_ip=10000, rate_session=10000, rate_auth=1000,
        auth_lockout_failures=4,
        search_cache_ttl_seconds=60,
        related_cache_ttl_seconds=60,
    )
    directory = TrackDirectory(db)
    primary, discovery, recognizer = FakePrimary(), FakeDiscoveryClient(), FakeRecognizerService()
    catalog = Catalog(cfg, discovery=discovery, primary=primary, directory=directory)  # type: ignore[arg-type]
    accounts = AccountService(db, cfg)
    art_requests: list[httpx.Request] = []
    artwork = ArtworkService(
        cfg, directory, root=str(tmp_path / "art"), guard=None, db=db,
        transport=httpx.MockTransport(art_handler(art_requests)),
        lookup_url="http://lookup.example.test/search", lookup_alt_url="http://alt.example.test/search",
    )
    services = deps.Services(
        settings=cfg,
        discovery=discovery,  # type: ignore[arg-type]
        audio=FakeAudio(),  # type: ignore[arg-type]
        lyrics=FakeLyricsService(),  # type: ignore[arg-type]
        recognizer=recognizer,  # type: ignore[arg-type]
        sessions=deps.SessionStore(cfg),
        session_limiter=deps.TokenBucketLimiter(10000),
        ip_limiter=deps.TokenBucketLimiter(10000),
        search_limiter=deps.TokenBucketLimiter(10000),
        recognize_limiter=deps.TokenBucketLimiter(1000),
        stream_limiter=deps.TokenBucketLimiter(10000),
        byte_budget=deps.ByteBudget(10**9),
        stream_concurrency=deps.ConcurrencyGuard(8),
        started_at=time.time(),
        db=db, directory=directory, primary=primary,  # type: ignore[arg-type]
        catalog=catalog, recommender=Recommender(catalog, accounts),
        artwork=artwork, accounts=accounts,
        auth_limiter=deps.TokenBucketLimiter(1000),
        status=StatusStore(db, cfg),
    )
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    register_error_handlers(app)
    for router in (routes_system, routes_catalog, routes_media, routes_art, routes_account, routes_admin, routes_seo):
        app.include_router(router.router, prefix="/api/v1")
    app.state.services = services
    client = TestClient(app)
    token = client.post("/api/v1/session", json={}).json()["token"]
    return Stack(
        client=client, app=app, services=services, primary=primary, discovery=discovery,
        recognizer=recognizer, art_requests=art_requests, headers={"X-Session-Token": token},
    )
