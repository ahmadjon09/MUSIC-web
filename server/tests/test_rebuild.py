"""A Space that was rebuilt: what a listener's browser sees afterwards.

The unit tests in ``test_mirror.py`` check the queue and the copy. This file checks the
promise the user actually cares about — sign in, upload a photo, come back after the volume
is gone, and find the account, the library, the photo and the status history still there,
without anybody pressing a button first.
"""

from __future__ import annotations

import os
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from src.api import deps, routes_account, routes_system
from src.core.config import Settings
from src.core.db import Database
from src.core.errors import register_error_handlers
from src.services.accounts import AccountService
from src.services.d1 import D1Client, D1Config
from src.services.mirror import Mirror
from src.services.status_store import OK, StatusStore

from .fakes import FakeAudio, FakeDiscoveryClient, FakeLyricsService, FakeRecognizerService
from .test_mirror import FakeD1


def _space(tmp_path: Any, fake: FakeD1, name: str) -> tuple[TestClient, deps.Services]:
    """A whole app on one directory, with the durable copy the fake holds."""
    root = tmp_path / name
    os.makedirs(root, exist_ok=True)
    settings = Settings(
        session_secret="stack-test-secret",
        environment="test",
        enforce_origin=False,
        data_dir=str(root / "data"),
        audio_cache_dir=str(root / "audio"),
        d1_account_id="acc",
        d1_database_id="db",
        d1_api_token="token",
        d1_restore_timeout_seconds=10,
        internal_metrics_token="operator-token",
    )
    db = Database(str(root / "local.db"))
    accounts = AccountService(db, settings)
    # Only the routers this file needs: the point is the account and status paths.
    audio = FakeAudio()
    status = StatusStore(db, settings)
    mirror = Mirror(
        db,
        D1Client(D1Config.from_settings(settings), transport=httpx.MockTransport(fake.handler)),
        settings,
        photos=accounts.photos,
    )
    accounts.mirror = mirror
    status.mirror = mirror
    services = deps.Services(
        settings=settings, audio=audio,  # type: ignore[arg-type]
        discovery=FakeDiscoveryClient(),  # type: ignore[arg-type]
        lyrics=FakeLyricsService(),  # type: ignore[arg-type]
        recognizer=FakeRecognizerService(),  # type: ignore[arg-type]
        sessions=deps.SessionStore(settings),
        db=db, accounts=accounts, status=status, mirror=mirror,
        session_limiter=deps.TokenBucketLimiter(10000),
        ip_limiter=deps.TokenBucketLimiter(10000),
        search_limiter=deps.TokenBucketLimiter(10000),
        recognize_limiter=deps.TokenBucketLimiter(1000),
        stream_limiter=deps.TokenBucketLimiter(10000),
        byte_budget=deps.ByteBudget(10**9),
        stream_concurrency=deps.ConcurrencyGuard(8),
        auth_limiter=deps.TokenBucketLimiter(10000),
        started_at=0.0,
    )
    from fastapi import FastAPI
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    register_error_handlers(app)
    for router in (routes_system, routes_account):
        app.include_router(router.router, prefix="/api/v1")
    app.state.services = services
    return TestClient(app), services


def _headers(client: TestClient) -> dict[str, str]:
    token = client.post("/api/v1/session", json={}).json()["token"]
    return {"X-Session-Token": token}


class TestAfterARebuild:
    async def test_the_listener_comes_back_to_their_account_library_and_photo(self, tmp_path: Any) -> None:
        fake = FakeD1()
        first, first_services = _space(tmp_path, fake, "before")
        headers = _headers(first)
        registered = first.post(
            "/api/v1/auth/register",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers=headers,
        )
        assert registered.status_code == 200, registered.text
        account = registered.json()
        auth = {**headers, "X-Auth-Token": account["token"]}
        first.post(
            "/api/v1/me/events",
            json={"events": [{"type": "like", "track_id": "p0123456789abcdef"}]},
            headers=auth,
        )
        photo = first.post(
            "/api/v1/me/photo",
            files={"file": ("me.png", _png(240, 180), "image/png")},
            data={"x": "0", "y": "0", "side": "1"},
            headers=auth,
        )
        assert photo.status_code == 200, photo.text
        assert photo.json()["avatar_style"] == "photo" and photo.json()["has_photo"] is True
        await first_services.mirror.flush(limit=200)
        assert fake.tables.get("acct_user"), "the account reached the copy before the rebuild"

        # ---- the volume is gone; the process starts again ----
        second, second_services = _space(tmp_path, fake, "after")
        counts = await second_services.mirror.boot()
        assert counts.get("users") == 1
        await second_services.status.load()

        # The anonymous session is per-process (the client opens a new one when it sees
        # ``session_invalid``), but the listener's own sign-in must survive: no
        # "sign in again" after a deploy.
        auth = {**_headers(second), "X-Auth-Token": account["token"]}
        me = second.get("/api/v1/me", headers=auth)
        assert me.status_code == 200, me.text
        assert me.json()["user"]["email"] == "ada@example.com"
        assert me.json()["user"]["id"] == account["user"]["id"]
        assert me.json()["user"]["avatar_style"] == "photo"

        assert [item["id"] for item in me.json()["library"]["likes"]] == ["p0123456789abcdef"]

        # ... and the picture itself is served again, from the Space's own disk.
        url = me.json()["user"]["avatar_url"].split("?")[0]
        served = second.get(url, headers=_headers(second))
        assert served.status_code == 200 and served.headers["content-type"] == "image/jpeg"

    async def test_the_status_page_has_its_history_without_a_manual_step(self, tmp_path: Any) -> None:
        fake = FakeD1()
        first, first_services = _space(tmp_path, fake, "before")
        for minutes in range(3):
            await first_services.status.record("api", OK, 20.0 + minutes * 5)
        await first_services.mirror.flush(limit=200)
        assert fake.tables.get("status_probe"), "the samples reached the copy"

        second, second_services = _space(tmp_path, fake, "after")
        await second_services.mirror.boot()
        # The warm-up the app runs at start-up, before it says it is ready.
        second_services.status.forget()
        await second_services.status.public_snapshot()

        page = second.get("/api/v1/uptime")
        assert page.status_code == 200, page.text
        body = page.json()
        api = next(component for component in body["components"] if component["id"] == "api")
        assert api["days"], "the 90-day row exists again"
        today = api["days"][-1]
        assert today["u"] is not None, "today's uptime survived the rebuild"

    async def test_an_account_deleted_before_the_rebuild_stays_deleted(self, tmp_path: Any) -> None:
        fake = FakeD1()
        first, first_services = _space(tmp_path, fake, "before")
        headers = _headers(first)
        account = first.post(
            "/api/v1/auth/register",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers=headers,
        ).json()
        auth = {**headers, "X-Auth-Token": account["token"]}
        assert first.post(
            "/api/v1/me/delete", json={"password": "correct horse battery"}, headers=auth
        ).status_code == 200
        await first_services.mirror.flush(limit=200)

        second, second_services = _space(tmp_path, fake, "after")
        await second_services.mirror.restore()
        again = second.post(
            "/api/v1/auth/login",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers=_headers(second),
        )
        assert again.status_code == 401, "a deleted account must not be restored"
        assert second.get("/api/v1/me", headers={**_headers(second), "X-Auth-Token": account["token"]}).status_code == 401

    async def test_operator_health_says_how_the_copy_is_doing(self, tmp_path: Any) -> None:
        fake = FakeD1()
        client, services = _space(tmp_path, fake, "space")
        assert client.get("/api/v1/internal/durable").status_code == 401
        body = client.get(
            "/api/v1/internal/durable", headers={"Authorization": "Bearer operator-token"}
        )
        assert body.status_code == 200, body.text
        report = body.json()
        assert report["enabled"] is True
        assert report["pending"] == 0
        # Nothing has been sent yet, so the copy has no schema; the report says so instead
        # of failing the request.
        assert report["schema_version"] is None
        services.mirror.queue("user", "abc123")
        assert client.get(
            "/api/v1/internal/durable", headers={"Authorization": "Bearer operator-token"}
        ).json()["pending"] == 1


def _png(width: int, height: int) -> bytes:
    from PIL import Image

    import io

    image = Image.new("RGB", (width, height))
    image.putdata([
        ((x * 255) // max(1, width - 1), (y * 255) // max(1, height - 1), 120)
        for y in range(height) for x in range(width)
    ])
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()
