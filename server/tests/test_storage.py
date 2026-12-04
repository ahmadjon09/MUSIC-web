"""The durable store: PostgreSQL, and what it promises to keep.

The account, the library, the picture and the uptime record live in PostgreSQL
and nowhere else. These are the promises the previous "durable copy" made, now
answered by the database itself:

* a listener signs in, likes a track, uploads a picture — and finds all of it
  still there after the process is replaced;
* an account that was deleted stays deleted;
* the operator can see whether the database is answering, and how much it holds.
"""

from __future__ import annotations

import io
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api import deps, routes_account, routes_system
from src.core.config import Settings
from src.core.errors import register_error_handlers
from src.core.pg import Database
from src.services.accounts import AccountService
from src.services.status_store import OK, StatusStore

from .fakes import FakeAudio, FakeDiscoveryClient, FakeLyricsService, FakeRecognizerService


def _space(database: Database, root: Any, name: str) -> tuple[TestClient, deps.Services]:
    """A whole app on one database, as a process would build it."""
    settings = Settings(
        session_secret="stack-test-secret",
        environment="test",
        enforce_origin=False,
        data_dir=str(root / name / "data"),
        audio_cache_dir=str(root / name / "audio"),
        internal_metrics_token="operator-token",
    )
    accounts = AccountService(database, settings)
    status = StatusStore(database, settings)
    services = deps.Services(
        settings=settings,
        audio=FakeAudio(),  # type: ignore[arg-type]
        discovery=FakeDiscoveryClient(),  # type: ignore[arg-type]
        lyrics=FakeLyricsService(),  # type: ignore[arg-type]
        recognizer=FakeRecognizerService(),  # type: ignore[arg-type]
        sessions=deps.SessionStore(settings),
        db=database, accounts=accounts, status=status,
        session_limiter=deps.TokenBucketLimiter(10000),
        ip_limiter=deps.TokenBucketLimiter(10000),
        search_limiter=deps.TokenBucketLimiter(10000),
        recognize_limiter=deps.TokenBucketLimiter(1000),
        stream_limiter=deps.TokenBucketLimiter(10000),
        byte_budget=deps.ByteBudget(10**9),
        stream_concurrency=deps.ConcurrencyGuard(8),
        started_at=0.0,
    )
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    register_error_handlers(app)
    for router in (routes_system, routes_account):
        app.include_router(router.router, prefix="/api/v1")
    app.state.services = services
    return TestClient(app), services


def _headers(client: TestClient) -> dict[str, str]:
    token = client.post("/api/v1/session", json={}).json()["token"]
    return {"X-Session-Token": token}


def _png(width: int, height: int) -> bytes:
    from PIL import Image

    image = Image.new("RGB", (width, height))
    image.putdata([
        ((x * 255) // max(1, width - 1), (y * 255) // max(1, height - 1), 120)
        for y in range(height) for x in range(width)
    ])
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


class TestTheDurableStore:
    async def test_the_listener_comes_back_to_their_account_library_and_photo(self, db: Database, tmp_path: Any) -> None:
        client, _services = _space(db, tmp_path, "before")
        headers = _headers(client)
        registered = client.post(
            "/api/v1/auth/register",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers=headers,
        )
        assert registered.status_code == 200, registered.text
        account = registered.json()
        auth = {**headers, "X-Auth-Token": account["token"]}
        client.post(
            "/api/v1/me/events",
            json={"events": [{"type": "like", "track_id": "p0123456789abcdef"}]},
            headers=auth,
        )
        photo = client.post(
            "/api/v1/me/photo",
            files={"file": ("me.png", _png(240, 180), "image/png")},
            data={"x": "0", "y": "0", "side": "1"},
            headers=auth,
        )
        assert photo.status_code == 200, photo.text
        assert photo.json()["avatar_style"] == "photo" and photo.json()["has_photo"] is True

        # ---- the process is replaced; the database is not ----
        restarted = Database(db.dsn, min_size=1, max_size=4)
        try:
            second, _second_services = _space(restarted, tmp_path, "after")
            # The anonymous session is per-process (the client opens a new one when it
            # sees ``session_invalid``), but the listener's own sign-in must survive:
            # no "sign in again" after a deploy.
            auth = {**_headers(second), "X-Auth-Token": account["token"]}
            me = second.get("/api/v1/me", headers=auth)
            assert me.status_code == 200, me.text
            assert me.json()["user"]["email"] == "ada@example.com"
            assert me.json()["user"]["id"] == account["user"]["id"]
            assert me.json()["user"]["avatar_style"] == "photo"
            assert [item["id"] for item in me.json()["library"]["likes"]] == ["p0123456789abcdef"]
        finally:
            restarted.close()

    async def test_the_status_page_has_its_history_without_a_manual_step(self, db: Database, tmp_path: Any) -> None:
        client, services = _space(db, tmp_path, "before")
        for minutes in range(3):
            await services.status.record("api", OK, 20.0 + minutes * 5)

        restarted = Database(db.dsn, min_size=1, max_size=4)
        try:
            second, second_services = _space(restarted, tmp_path, "after")
            second_services.status.forget()
            await second_services.status.public_snapshot()

            page = second.get("/api/v1/uptime")
            assert page.status_code == 200, page.text
            body = page.json()
            api = next(component for component in body["components"] if component["id"] == "api")
            assert api["days"], "the 90-day row exists again"
            today = api["days"][-1]
            assert today["u"] is not None, "today's uptime survived the restart"
        finally:
            restarted.close()

    async def test_an_account_deleted_before_the_restart_stays_deleted(self, db: Database, tmp_path: Any) -> None:
        client, _services = _space(db, tmp_path, "before")
        headers = _headers(client)
        account = client.post(
            "/api/v1/auth/register",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers=headers,
        ).json()
        auth = {**headers, "X-Auth-Token": account["token"]}
        assert client.post(
            "/api/v1/me/delete", json={"password": "correct horse battery"}, headers=auth
        ).status_code == 200

        restarted = Database(db.dsn, min_size=1, max_size=4)
        try:
            second, _second_services = _space(restarted, tmp_path, "after")
            again = second.post(
                "/api/v1/auth/login",
                json={"email": "ada@example.com", "password": "correct horse battery"},
                headers=_headers(second),
            )
            assert again.status_code == 401, "a deleted account must not come back"
            assert second.get("/api/v1/me", headers={**_headers(second), "X-Auth-Token": account["token"]}).status_code == 401
        finally:
            restarted.close()

    async def test_the_operator_health_says_how_the_store_is_doing(self, db: Database, tmp_path: Any) -> None:
        client, _services = _space(db, tmp_path, "space")
        assert client.get("/api/v1/internal/storage").status_code == 401
        body = client.get(
            "/api/v1/internal/storage", headers={"Authorization": "Bearer operator-token"}
        )
        assert body.status_code == 200, body.text
        report = body.json()
        assert report["connected"] is True
        assert report["users"] == 0
        assert report["migrations"] >= 1
        assert report["applied_migrations"]

    async def test_the_migrations_are_applied_once_and_recorded(self, db: Database) -> None:
        again = Database(db.dsn, min_size=1, max_size=4)
        try:
            applied = again.read_sync(
                lambda c: c.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()
            )
            assert applied, "the migrations are recorded"
            names = [row["version"] for row in applied]
            assert names == sorted(names)
            assert len(names) == len(set(names))
        finally:
            again.close()

    async def test_a_deleted_account_leaves_nothing_behind(self, db: Database) -> None:
        accounts = AccountService(db, Settings(session_secret="test"))
        user, token, _expires = await accounts.register("gone@example.com", "correct horse battery")
        await accounts.record_events(user.id, [{"type": "like", "track_id": "p0123456789abcdef"}])
        await accounts.record_events(user.id, [{"type": "search", "q": "rayhon"}])
        assert await accounts.delete_account(user.id, "correct horse battery") is True

        left = db.read_sync(
            lambda c: c.execute(
                "SELECT (SELECT COUNT(*) FROM users) AS users, "
                "(SELECT COUNT(*) FROM auth_tokens) AS tokens, "
                "(SELECT COUNT(*) FROM likes) AS likes, "
                "(SELECT COUNT(*) FROM plays) AS plays, "
                "(SELECT COUNT(*) FROM search_terms) AS searches"
            ).fetchone()
        )
        assert dict(left) == {"users": 0, "tokens": 0, "likes": 0, "plays": 0, "searches": 0}
        assert token
