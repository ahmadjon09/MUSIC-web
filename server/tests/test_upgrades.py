"""Regression coverage for account documents, feeds, baseline provenance and shares."""
from __future__ import annotations

import asyncio
import io
import time

import pytest
from PIL import Image

from src.api.routes_seo import render_card
from src.core.config import Settings
from src.core.db import Database
from src.core.errors import InvalidRequest
from src.services.account_documents import AccountDocuments
from src.services.accounts import AccountService
from src.services.catalog.extended import query_variants
from src.services.feeds import FeedWorker, TTL
from src.services.status_store import StatusStore


async def account(db):
    return (await AccountService(db, Settings(session_secret="test")).register("new@example.com", "correct horse battery"))[0]


async def test_documents_conflicts_tombstones_and_isolation():
    db = Database(":memory:")
    user = await account(db)
    service = AccountDocuments(db)
    first = await service.patch(user.id, {"playlist:pl_one": {"value": {"name": "One"}, "revision": 0}})
    assert first["playlist:pl_one"]["revision"] == 1
    assert await service.read(user.id, version=1) == {}
    # A stale device cannot overwrite a document it never read.
    stale = await service.patch(user.id, {"playlist:pl_one": {"value": {"name": "Old"}, "revision": 0}})
    assert stale == first
    removed = await service.patch(user.id, {"playlist:pl_one": {"value": None, "revision": 1}})
    assert removed["playlist:pl_one"] == {"value": None, "revision": 2}
    assert await service.read("different-account") == {}
    with pytest.raises(InvalidRequest):
        await service.patch(user.id, {"invalid": {"value": True}})
    await AccountService(db, Settings(session_secret="test")).delete_account(user.id, "correct horse battery")
    assert await service.read(user.id) == {}
    db.close()


async def test_registration_consent_is_atomic():
    db = Database(":memory:")
    service = AccountService(db, Settings(session_secret="test"))
    with pytest.raises(InvalidRequest):
        await service.register("name@example.com", "correct horse battery", display_name="New Name", terms_accepted=False)
    assert db.read_sync(lambda c: c.execute("SELECT COUNT(*) FROM users").fetchone()[0]) == 0
    user, _, _ = await service.register("name@example.com", "correct horse battery", display_name="New Name", terms_accepted=True)
    assert user.display_name == "New Name"
    assert db.read_sync(lambda c: c.execute("SELECT version FROM account_consent WHERE user_id=?", (user.id,)).fetchone()[0]) == "2026-11"
    db.close()


async def test_status_uses_only_actual_measurements_and_records_starts():
    db = Database(":memory:")
    store = StatusStore(db, Settings(session_secret="test"))
    await store.bootstrap()
    before = await store.snapshot()
    api = before["components"][0]
    assert not any(day.get("synthetic") for day in api["days"])
    assert all(day["ms"] is None for day in api["days"])
    assert api["uptime_90d"] is None
    await store.record("api", "ok", 42)
    live = await store.snapshot()
    assert live["components"][0]["uptime_90d"] == 100
    assert live["components"][0]["days"][-1]["ms"] == 42
    await store.bootstrap()
    count = db.read_sync(lambda c: c.execute("SELECT COUNT(*) FROM status_daily WHERE synthetic=1").fetchone()[0])
    assert count == 0
    assert len((await store.snapshot())["restarts"]) == 2
    db.close()


class Recommendations:
    calls = 0
    async def recommend(self, **kwargs):
        self.calls += 1
        await asyncio.sleep(0.01)
        return [{"id": str(self.calls)}], None


async def test_feeds_singleflight_persist_and_refresh_after_12_hours():
    db = Database(":memory:")
    user = await account(db)
    recommendations = Recommendations()
    worker = FeedWorker(db, recommendations)
    a, b = await asyncio.gather(worker.get(user.id), worker.get(user.id))
    assert a == b and recommendations.calls == 1
    assert (await FeedWorker(db, recommendations).get(user.id)) == a
    await worker.get(user.id, refresh=True)
    assert recommendations.calls == 2
    await db.write(lambda c: c.execute("UPDATE recommendation_feed SET generated_at=?", (int(time.time()) - TTL - 1,)))
    stale = await worker.get(user.id)
    assert stale["items"][0]["id"] == "2"
    await asyncio.gather(*list(worker.pending.values()))
    assert recommendations.calls == 3
    await worker.stop()
    db.close()


def test_uzbek_apostrophes_and_cyrillic():
    assert query_variants("  Oʻzbek  qo‘shiq ") == ["O'zbek qo'shiq", "Ozbek qoshiq"]
    assert "shahzoda" in query_variants("Шаҳзода")
    assert query_variants("Artist") == ["Artist"]


def test_og_is_a_real_social_sized_png():
    result = render_card("Qo‘shiq <script>", "Исполнитель", None)
    with Image.open(io.BytesIO(result)) as image:
        assert image.size == (1200, 630)
        assert image.format == "PNG"


def test_new_signup_endpoint_requires_name_and_consent(stack):
    client = stack.client
    credentials = {"email": "wizard@example.com", "password": "correct horse battery"}
    assert client.post("/api/v1/auth/register-v2", json=credentials, headers=stack.headers).status_code == 400
    credentials.update(display_name="Wizard", terms_accepted=True)
    response = client.post("/api/v1/auth/register-v2", json=credentials, headers=stack.headers)
    assert response.status_code == 200
    token = response.json()["token"]
    headers = {**stack.headers, "X-Auth-Token": token}
    assert response.json()["user"]["display_name"] == "Wizard"
    state = client.patch("/api/v1/me/state", headers=headers, json={"changes": {"preference:language": {"value": "uz", "revision": 0}}})
    assert state.json()["preference:language"]["value"] == "uz"
    assert "no-store" in state.headers["cache-control"]


async def test_extended_source_keeps_transliterated_results_and_caches(monkeypatch):
    from src.services.catalog.extended import ExtendedSource
    from src.services.catalog.parser import Row
    source = ExtendedSource()
    calls = []
    async def repository(query):
        calls.append(query)
        return [Row(key="public:one", title="Sevgi", artist="Shahzoda", mp3_url="https://audio.example.test/song.mp3")]
    monkeypatch.setattr(source, "_repository", repository)
    monkeypatch.setenv("PUBLIC_MP3_INDEXES", "")
    try:
        results = await source.search("Шаҳзода")
        assert results and results[0].artist == "Shahzoda"
        assert len(calls) == 2
        assert await source.search("Шаҳзода") == results
        assert len(calls) == 2
    finally:
        await source.close()
