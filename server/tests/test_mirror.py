"""The durable copy: what is queued, what is sent, and what a rebuilt disk gets back.

The edge database is replaced by a fake that keeps the rows an SQL-ish statement would
produce for the handful of inserts and selects the mirror issues. That is enough to test
the two things that matter: a write is queued and then sent, and an empty local database
is filled again from the copy.
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
from typing import Any, Sequence

import httpx
import pytest

os.environ.setdefault("SESSION_SECRET", "mirror-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.db import Database  # noqa: E402
from src.services.accounts import AccountService  # noqa: E402
from src.services.d1 import D1Client, D1Config, D1Unavailable, Statement  # noqa: E402
from src.services.mirror import KINDS, Mirror  # noqa: E402
from src.services.mirror_schema import SCHEMA, split  # noqa: E402
from src.services.status_store import DOWN, OK, StatusStore  # noqa: E402
from tests.test_profile_photo import gradient  # noqa: E402
from PIL import Image  # noqa: E402


# --------------------------------------------------------------------------- #
# a fake edge database
# --------------------------------------------------------------------------- #
class FakeD1:
    """Records statements the way the real API returns them: one result per statement."""

    def __init__(self) -> None:
        self.batches: list[list[Statement]] = []
        self.tables: dict[str, list[dict[str, Any]]] = {}
        self.fail_with: D1Unavailable | None = None
        self.requests = 0

    # the httpx side
    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests += 1
        if self.fail_with is not None:
            raise self.fail_with
        payload = json.loads(request.content)
        results = []
        batch = payload.get("batch") or [payload]
        self.batches.append([Statement(item["sql"], tuple(item.get("params") or ())) for item in batch])
        for item in batch:
            statement = Statement(item["sql"], tuple(item.get("params") or ()))
            results.append({"results": self.apply(statement), "success": True, "meta": {"changes": 1}})
        return httpx.Response(200, json={"success": True, "result": results, "errors": [], "messages": []})

    def apply(self, statement: Statement) -> list[dict[str, Any]]:
        if "\n" in statement.sql:
            return []  # a CREATE TABLE: the fake does not need its shape
        sql = " ".join(statement.sql.split())
        if sql.upper().startswith(("CREATE", "SELECT 1")):
            return []
        table = _table_of(sql)
        if table is None:
            return []
        if sql.upper().startswith("INSERT INTO MIRROR_STATE"):
            self.tables.setdefault("mirror_state", []).append(dict(zip(_columns_of(sql), statement.params)))
            return []
        if sql.upper().startswith("INSERT INTO MIRROR_STATE"):
            return []
        rows = self.tables.setdefault(table, [])
        if sql.upper().startswith("SELECT"):
            if table in ("status_probe", "status_daily", "status_incident", "acct_user", "acct_token",
                         "acct_like", "acct_play", "acct_search", "acct_photo", "acct_document", "acct_consent", "acct_feed", "acct_access", "acct_audit", "status_restart", "mirror_state"):
                return [dict(row) for row in rows]
            return []
        if sql.upper().startswith("DELETE"):
            column = "id" if table == "acct_user" else "user_id"
            keep = [row for row in rows if row.get(column) != statement.params[0]]
            rows[:] = keep
            return []
        if sql.upper().startswith("UPDATE") and table == "acct_user":
            for row in rows:
                if row.get("id") == statement.params[-1]:
                    row["deleted"] = 1
            return []
        keys = _columns_of(sql)
        values = statement.params
        row = dict(zip(keys, values))
        if table == "acct_user":
            existing = next((r for r in rows if r.get("id") == row.get("id")), None)
            if existing:
                existing.update(row)
            else:
                row.setdefault("deleted", 0)
                rows.append(row)
        else:
            rows.append(row)
        return []


def _table_of(sql: str) -> str | None:
    match = re.search(r"(?:INTO|FROM|UPDATE)\s+([a-z_]+)", sql, re.IGNORECASE)
    return match.group(1) if match else None


def _columns_of(sql: str) -> list[str]:
    match = re.search(r"\(([^)]+)\)\s*VALUES", sql, re.IGNORECASE)
    if not match:
        return []
    return [part.strip() for part in match.group(1).split(",")]


def make_mirror(tmp_path: Any, fake: FakeD1 | None = None, **overrides: Any) -> tuple[Mirror, AccountService, Database]:
    fake = fake or FakeD1()
    settings = Settings(
        session_secret="mirror-test-secret",
        data_dir=str(tmp_path),
        enforce_origin=False,
        d1_account_id="acc",
        d1_database_id="db",
        d1_api_token="token",
        **overrides,
    )
    db = Database(str(tmp_path / "local.db"))
    client = D1Client(
        D1Config.from_settings(settings),
        transport=httpx.MockTransport(fake.handler),
        sleep=_no_sleep,
    )
    accounts = AccountService(db, settings)
    mirror = Mirror(db, client, settings, photos=accounts.photos)
    accounts.mirror = mirror
    return mirror, accounts, db


async def _no_sleep(_seconds: float) -> None:
    return None


# --------------------------------------------------------------------------- #
# the queue
# --------------------------------------------------------------------------- #
class TestQueue:
    def test_a_write_queues_one_job_per_thing_that_changed(self, tmp_path: Any) -> None:
        mirror, accounts, _db = make_mirror(tmp_path)
        asyncio.get_event_loop_policy()
        user, _token, _exp = _run(accounts.register("ada@example.com", "correct horse battery"))
        queued = _jobs(mirror)
        assert ("user", user.id) in queued

    def test_a_burst_collapses_into_one_job(self, tmp_path: Any) -> None:
        mirror, _accounts, _db = make_mirror(tmp_path)
        for _ in range(5):
            mirror.queue("likes", "abc123")
        assert _jobs(mirror) == [("likes", "abc123")]

    def test_nothing_is_queued_when_the_copy_is_off(self, tmp_path: Any) -> None:
        settings = Settings(session_secret="x", data_dir=str(tmp_path), enforce_origin=False)
        db = Database(str(tmp_path / "local.db"))
        mirror = Mirror(db, D1Client(D1Config.from_settings(settings)), settings)
        assert mirror.enabled is False
        mirror.queue("user", "abc")
        assert mirror.pending() == 0
        assert _run(mirror.flush()) == 0


def _jobs(mirror: Mirror) -> list[tuple[str, str]]:
    rows = mirror.db.read_sync(
        lambda c: c.execute("SELECT kind, key FROM mirror_outbox ORDER BY id").fetchall()
    )
    return [(row["kind"], row["key"]) for row in rows]


def _run(coro: Any) -> Any:
    return asyncio.get_event_loop().run_until_complete(coro) if not asyncio._get_running_loop() else None


# --------------------------------------------------------------------------- #
# the drain
# --------------------------------------------------------------------------- #
class TestDrain:
    async def test_a_registered_account_is_sent_and_the_queue_empties(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        user, token, _exp = await accounts.register("ada@example.com", "correct horse battery")

        cleared = await mirror.flush()
        assert cleared >= 1
        assert mirror.pending() == 0
        sent = fake.tables["acct_user"]
        assert [row["email"] for row in sent] == ["ada@example.com"]
        assert sent[0]["password_hash"].startswith("scrypt$")
        # Sign-ins travel with the account, so a rebuilt Space keeps the device signed in.
        assert any(row["user_id"] == user.id for row in fake.tables.get("acct_token", []))

    async def test_likes_and_plays_and_searches_travel(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        user, _token, _exp = await accounts.register("ada@example.com", "correct horse battery")
        await accounts.record_events(user.id, [
            {"type": "like", "track_id": "p0123456789abcdef", "at": 1_700_000_000},
            {"type": "search", "q": "rayhon"},
            {"type": "play", "client_id": "client-000001", "track_id": "p0123456789abcdef",
             "listened_ms": 90_000, "duration_ms": 100_000},
        ])
        await mirror.flush(limit=100)
        assert fake.tables["acct_like"][0]["track_id"] == "p0123456789abcdef"
        assert fake.tables["acct_search"][0]["term"] == "rayhon"
        assert fake.tables["acct_play"][0]["listened_ms"] == 90_000

    async def test_a_failure_keeps_the_job_and_counts_the_attempt(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        await accounts.register("ada@example.com", "correct horse battery")
        fake.fail_with = D1Unavailable("down", code="d1_unreachable")

        assert await mirror.flush() == 0
        assert mirror.pending() == 2  # the account and its first sign-in
        rows = mirror.db.read_sync(lambda c: c.execute("SELECT attempts, last_error FROM mirror_outbox").fetchall())
        assert [row["attempts"] for row in rows] == [1, 1]
        assert {row["last_error"] for row in rows} == {"d1_unreachable"}

        # ... and recovers without anything being lost.
        fake.fail_with = None
        assert await mirror.flush() == 2
        assert mirror.pending() == 0

    async def test_the_queue_gives_up_on_a_job_that_never_works(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        await accounts.register("ada@example.com", "correct horse battery")
        fake.fail_with = D1Unavailable("down", code="d1_denied")
        for _ in range(10):
            await mirror.flush()
        assert mirror.pending() == 0

    async def test_deleting_an_account_leaves_a_mark_not_a_missing_row(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        user, _token, _exp = await accounts.register("ada@example.com", "correct horse battery")
        await mirror.flush()
        assert fake.tables["acct_user"][0]["deleted"] == 0

        await accounts.delete_account(user.id, "correct horse battery")
        await mirror.flush(limit=100)
        assert fake.tables["acct_user"][0]["deleted"] == 1
        assert fake.tables["acct_token"] == []

    async def test_removing_a_like_reaches_the_copy_as_a_tombstone(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        user, _token, _exp = await accounts.register("ada@example.com", "correct horse battery")
        await accounts.record_events(user.id, [{"type": "like", "track_id": "p0123456789abcdef"}])
        await mirror.flush(limit=100)
        await accounts.record_events(user.id, [{"type": "unlike", "track_id": "p0123456789abcdef"}])
        # The tombstone is an UPDATE; the fake records it as a statement, which is the
        # part that matters: a plain re-read would have said "this like never existed".
        before = len(fake.batches)
        await mirror.flush(limit=100)
        statements = [statement.sql for batch in fake.batches[before:] for statement in batch]
        assert any(sql.startswith("UPDATE acct_like") for sql in statements)

    async def test_the_status_record_is_sent_in_batches(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, _accounts, db = make_mirror(tmp_path, fake)
        status = StatusStore(db, mirror.settings)
        status.mirror = mirror
        await status.record("api", OK, 12.0)
        await asyncio.sleep(0)
        # The first probe queues it; the next ones inside the window do not.
        assert ("status", "record") in _jobs(mirror)
        await mirror.flush()
        assert fake.tables["status_probe"][0]["component"] == "api"

    async def test_health_reports_the_copy_without_touching_the_network(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        await accounts.register("ada@example.com", "correct horse battery")
        report = mirror.status()
        assert report["enabled"] is True
        assert report["pending"] == 2
        assert fake.requests == 0


# --------------------------------------------------------------------------- #
# a Space that came back with an empty disk
# --------------------------------------------------------------------------- #
class TestRestore:
    async def test_an_account_and_its_library_come_back(self, tmp_path: Any) -> None:
        # 1. A Space with its disk: register, like, play, search, and send it all up.
        fake = FakeD1()
        first_mirror, first_accounts, _db = make_mirror(tmp_path / "one", fake)
        os.makedirs(tmp_path / "one", exist_ok=True)
        user, token, _exp = await first_accounts.register("ada@example.com", "correct horse battery")
        await first_accounts.record_events(user.id, [
            {"type": "like", "track_id": "p0123456789abcdef", "at": 1_700_000_000},
            {"type": "search", "q": "rayhon"},
        ])
        await first_mirror.flush(limit=100)

        # 2. A rebuild: same durable copy, a brand-new empty disk.
        os.makedirs(tmp_path / "two", exist_ok=True)
        second_mirror, second_accounts, _db = make_mirror(tmp_path / "two", fake)
        counts = await second_mirror.restore()
        assert counts["users"] == 1
        assert counts["likes"] == 1

        # The same account, with the same password and the same sign-in still working.
        restored = await second_accounts.authenticate(token)
        assert restored is not None and restored.email == "ada@example.com"
        library = await second_accounts.library(restored.id)
        assert [entry["id"] for entry in library["likes"]] == ["p0123456789abcdef"]
        assert library["searches"][0]["q"] == "rayhon"

    async def test_a_local_account_is_never_overwritten_by_an_older_copy(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        user, _token, _exp = await accounts.register("ada@example.com", "correct horse battery")
        await accounts.update_profile(user.id, display_name="Ada L")
        # The copy still says "ada": the local row is newer and must win.
        await mirror.restore()
        row = mirror.db.read_sync(lambda c: c.execute("SELECT display_name FROM users WHERE id = ?", (user.id,)).fetchone())
        assert row["display_name"] == "Ada L"

    async def test_a_photo_comes_back_as_a_picture(self, tmp_path: Any) -> None:
        # 1. Upload on a Space with its disk, and send it to the copy.
        fake = FakeD1()
        first_mirror, first_accounts, _db = make_mirror(tmp_path / "one", fake)
        user, _token, _exp = await first_accounts.register("ada@example.com", "correct horse battery")
        photo_user = await first_accounts.set_photo(user.id, gradient(600, 400), crop_x=0.1, crop_y=0.0, crop_side=0.5)
        original = first_accounts.photos.read(user.id, "lg")
        assert original is not None
        await first_mirror.flush(limit=100)
        stored = fake.tables["acct_photo"][0]
        assert stored["bytes"], "the copy must carry the picture, not only its digest"

        # 2. A rebuild: empty disk, same copy.
        second_mirror, second_accounts, _db = make_mirror(tmp_path / "two", fake)
        counts = await second_mirror.restore()
        assert counts["photos"] == 1 and counts["photo_bytes"] == 1

        restored = await second_accounts.authenticate(_token)
        assert restored is not None and restored.photo == photo_user.photo
        again = second_accounts.photos.read(restored.id, "lg")
        assert again is not None and again[0] == original[0], "the 512px square comes back byte for byte"
        # ... and the two smaller sizes exist again, at the right dimensions.
        for size, edge in (("sm", 64), ("md", 160)):
            cut = second_accounts.photos.read(restored.id, size)
            assert cut is not None
            with Image.open(io.BytesIO(cut[0])) as frame:
                assert frame.size == (edge, edge)

    async def test_removing_a_photo_leaves_nothing_behind_to_restore(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        user, _token, _exp = await accounts.register("ada@example.com", "correct horse battery")
        await accounts.set_photo(user.id, gradient(600, 400))
        await mirror.flush(limit=100)
        assert fake.tables["acct_photo"], "the upload reached the copy"

        await accounts.clear_photo(user.id)
        await mirror.flush(limit=100)
        assert fake.tables["acct_photo"] == [], "a removed photo must not come back on the next boot"

    async def test_a_restore_that_times_out_leaves_the_app_alone(self, tmp_path: Any) -> None:
        fake = FakeD1()
        mirror, _accounts, _db = make_mirror(tmp_path, fake, d1_restore_timeout_seconds=5)

        async def slow(_seconds: float) -> None:
            raise asyncio.TimeoutError

        async def never(_self: Any) -> dict[str, int]:
            await asyncio.sleep(30)
            return {}

        mirror._restore = never.__get__(mirror)  # type: ignore[method-assign]
        original = asyncio.wait_for

        async def instant(coro: Any, timeout: float) -> Any:
            return await original(coro, 0.01)

        asyncio.wait_for = instant  # type: ignore[assignment]
        try:
            assert await mirror.restore() == {}
        finally:
            asyncio.wait_for = original  # type: ignore[assignment]
        assert mirror.status()["enabled"] is True


# --------------------------------------------------------------------------- #
# the transport
# --------------------------------------------------------------------------- #
class TestD1Client:
    def config(self) -> D1Config:
        return D1Config(account_id="acc", database_id="db", token="tok", api_url="https://example.test/client/v4")

    async def test_statements_travel_as_one_batch(self) -> None:
        seen: list[Any] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(json.loads(request.content))
            assert request.headers["authorization"] == "Bearer tok"
            return httpx.Response(200, json={
                "success": True,
                "result": [{"results": [{"n": 1}], "meta": {"changes": 1}}, {"results": [], "meta": {"changes": 2}}],
            })

        client = D1Client(self.config(), transport=httpx.MockTransport(handler))
        answers = await client.execute([Statement("SELECT 1"), Statement("DELETE FROM t WHERE id = ?", (7,))])
        assert seen[0]["batch"][1] == {"sql": "DELETE FROM t WHERE id = ?", "params": [7]}
        assert answers[0].rows == [{"n": 1}]
        assert sum(a.changes for a in answers) == 3
        await client.close()

    async def test_a_refused_token_is_its_own_code(self) -> None:
        client = D1Client(self.config(), transport=httpx.MockTransport(
            lambda _r: httpx.Response(403, json={"success": False, "errors": [{"code": 7403}]})
        ))
        with pytest.raises(D1Unavailable) as caught:
            await client.query("SELECT 1")
        assert caught.value.code == "d1_denied"
        await client.close()

    async def test_it_retries_a_5xx_then_succeeds(self) -> None:
        calls = {"n": 0}

        def handler(_request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            if calls["n"] == 1:
                return httpx.Response(503, json={"success": False})
            return httpx.Response(200, json={"success": True, "result": [{"results": [{"ok": True}], "meta": {}}]})

        client = D1Client(self.config(), transport=httpx.MockTransport(handler), sleep=_no_sleep)
        assert await client.query("SELECT 1") == [{"ok": True}]
        assert calls["n"] == 2
        await client.close()

    async def test_an_unconfigured_client_says_so_instead_of_calling_out(self) -> None:
        client = D1Client(D1Config())
        assert client.enabled is False
        with pytest.raises(D1Unavailable) as caught:
            await client.query("SELECT 1")
        assert caught.value.code == "d1_disabled"

    async def test_no_secret_reaches_a_log(self, tmp_path: Any, caplog: pytest.LogCaptureFixture) -> None:
        fake = FakeD1()
        mirror, accounts, _db = make_mirror(tmp_path, fake)
        await accounts.register("ada@example.com", "correct horse battery")
        with caplog.at_level("DEBUG"):
            await mirror.flush()
            fake.fail_with = D1Unavailable("down")
            await mirror.flush()
        text = "\n".join(record.getMessage() for record in caplog.records)
        assert "correct horse battery" not in text
        assert "scrypt$" not in text
        assert "token" not in text.lower().replace("token_hash", "")


def test_every_kind_the_mirror_knows_is_reachable() -> None:
    assert KINDS == {"user", "tokens", "likes", "plays", "searches", "photo", "documents", "delete", "status"}


def test_the_schema_covers_every_table_a_snapshot_writes() -> None:
    statements = [statement for block in SCHEMA for statement in split(block)]
    created = {
        re.search(r"CREATE TABLE IF NOT EXISTS ([a-z_]+)", sql).group(1)  # type: ignore[union-attr]
        for sql in statements if sql.startswith("CREATE TABLE")
    }
    assert {"acct_user", "acct_token", "acct_like", "acct_play", "acct_search", "acct_photo",
            "status_probe", "status_daily", "status_incident", "mirror_state", "mirror_outbox"} <= created


async def test_documents_consent_feeds_and_restarts_survive_rebuild(tmp_path):
    from src.services.account_documents import AccountDocuments
    fake = FakeD1()
    first, accounts, db = make_mirror(tmp_path / "first", fake)
    user, _, _ = await accounts.register("documents@example.com", "correct horse battery", display_name="Listener", terms_accepted=True)
    documents = AccountDocuments(db, first)
    await documents.patch(user.id, {"playlist:pl_saved": {"value": {"name": "Saved"}, "revision": 0}})
    await documents.patch(user.id, {"playlist:pl_saved": {"value": None, "revision": 1}})
    await db.write(lambda c: c.execute("INSERT INTO recommendation_feed(user_id,items,generated_at) VALUES (?,?,?)", (user.id, '[{"id":"saved"}]', 123)))
    await StatusStore(db, Settings(session_secret="test")).bootstrap()
    first.queue("documents", user.id)
    first.queue("status", "record")
    await first.flush(limit=100)
    assert fake.tables["acct_document"][0]["revision"] == 2
    assert fake.tables["acct_document"][0]["value"] == "null"
    second, _, restored = make_mirror(tmp_path / "second", fake)
    counts = await second.restore()
    assert counts["account_document"] == counts["account_consent"] == counts["recommendation_feed"] == counts["restarts"] == 1
    assert (await AccountDocuments(restored).read(user.id))["playlist:pl_saved"] == {"value": None, "revision": 2}
    assert restored.read_sync(lambda c: c.execute("SELECT version FROM account_consent").fetchone()[0]) == "2026-11"
    await first.client.close()
    await second.client.close()
    db.close()
    restored.close()


async def test_access_and_audit_survive_rebuild(tmp_path):
    from src.services.admin import AdminService
    fake = FakeD1()
    first, accounts, db = make_mirror(tmp_path / 'one', fake)
    admin, _, _ = await accounts.register('operator@example.com', 'correct horse battery')
    user, _, _ = await accounts.register('listener@example.com', 'correct horse battery')
    await db.write(lambda c: c.execute("INSERT INTO account_access(user_id,role,updated_at) VALUES (?,'admin',1)", (admin.id,)))
    first.queue('documents', admin.id)
    await AdminService(db, accounts, first).change(admin.id, user.id, 'ban', 'Abuse')
    await first.flush(limit=100)
    second, restored_accounts, restored = make_mirror(tmp_path / 'two', fake)
    await second.restore()
    assert (await restored_accounts.fresh(admin.id)).role == 'admin'
    assert (await restored_accounts.fresh(user.id)).banned
    assert (await AdminService(restored).audit())[0]['action'] == 'ban'
    await first.client.close()
    await second.client.close()
    db.close()
    restored.close()
