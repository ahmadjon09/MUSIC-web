"""Accounts: email and password only, instant access, history, likes, searches.

Service-level tests drive ``AccountService`` with an injected clock; API-level tests
go through the real routes and error handlers.
"""

from __future__ import annotations

import os
import re
import xml.etree.ElementTree as ET
from typing import Any

import pytest

os.environ.setdefault("SESSION_SECRET", "accounts-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.config import Settings  # noqa: E402
from src.core.pg import Database  # noqa: E402
from src.core.errors import AccountLocked, EmailTaken, InvalidCredentials, InvalidRequest  # noqa: E402
from src.services.accounts import (  # noqa: E402
    AccountService,
    check_password,
    display_name_from_email,
    hash_password,
    make_avatar_seed,
    normalise_email,
    normalise_term,
    play_weight,
    verify_password,
)
from src.services.avatar import avatar_svg, valid_seed  # noqa: E402

from .conftest import Stack  # noqa: E402
from .fakes import dtrack  # noqa: E402

T0 = 1_800_000_000.0
PASSWORD = "correct horse battery"


class Clock:
    def __init__(self, now: float = T0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def service(db: Database, clock: Clock | None = None, **settings: Any) -> tuple[AccountService, Clock]:
    clock = clock or Clock()
    cfg = Settings(session_secret="x", auth_lockout_failures=3, auth_lockout_seconds=600, **settings)
    return AccountService(db, cfg, clock=clock), clock


def pid(n: int) -> str:
    return f"p{n:016x}"


# --------------------------------------------------------------------------- #
# pure helpers
# --------------------------------------------------------------------------- #
class TestHelpers:
    @pytest.mark.parametrize(
        ("email", "name"),
        [
            ("ada.lovelace@example.com", "ada.lovelace"),
            ("Ada.Lovelace+news@Example.com", "ada.lovelace"),  # normalised first in practice; prefix before "+"
            ("x@example.com", "x"),
            ("_-.@example.com", "listener"),
            ("a" * 64 + "@example.com", "a" * 32),
        ],
    )
    def test_display_name_comes_from_the_email_prefix(self, email: str, name: str) -> None:
        assert display_name_from_email(email.lower() if "Ada" in email else email) == name

    @pytest.mark.parametrize("email", ["", "plain", "a@b", "a b@example.com", "a@example", "@example.com", "a@@example.com", "a" * 300 + "@example.com"])
    def test_bad_emails_are_rejected(self, email: str) -> None:
        with pytest.raises(InvalidRequest):
            normalise_email(email)

    def test_email_is_trimmed_and_lowercased(self) -> None:
        assert normalise_email("  Ada.Lovelace@Example.COM ") == "ada.lovelace@example.com"

    @pytest.mark.parametrize("password", ["short", "x" * 129, "password", "12345678", "ada.lovelace"])
    def test_weak_passwords_are_rejected(self, password: str) -> None:
        with pytest.raises(InvalidRequest):
            check_password(password, "ada.lovelace@example.com")

    def test_a_long_passphrase_is_fine(self) -> None:
        check_password(PASSWORD, "ada@example.com")
        check_password("x" * 128, "ada@example.com")

    def test_hash_is_salted_and_verifies(self) -> None:
        a, b = hash_password(PASSWORD), hash_password(PASSWORD)
        assert a != b and a.startswith("scrypt$")
        assert PASSWORD not in a
        assert verify_password(PASSWORD, a) and not verify_password("wrong", a)
        assert not verify_password(PASSWORD, "garbage") and not verify_password(PASSWORD, "md5$1$2$3$4$5")

    def test_avatar_seed_depends_on_the_id_not_just_the_email(self) -> None:
        assert make_avatar_seed("a1", "x@example.com") != make_avatar_seed("a2", "x@example.com")
        assert make_avatar_seed("a1", "x@example.com") == make_avatar_seed("a1", "x@example.com")
        assert re.fullmatch(r"[0-9a-f]{64}", make_avatar_seed("a1", "x@example.com"))

    @pytest.mark.parametrize(
        ("listened", "duration", "completed", "positive"),
        [(200_000, 200_000, True, True), (150_000, 200_000, False, True), (10_000, 200_000, False, False), (45_000, 0, False, True), (5_000, 0, False, None)],
    )
    def test_play_weight_rewards_full_listens_and_penalises_skips(
        self, listened: int, duration: int, completed: bool, positive: bool | None
    ) -> None:
        weight = play_weight(listened, duration, completed)
        if positive is None:
            assert weight == 0.0
        else:
            assert (weight > 0) is positive

    def test_search_terms_are_normalised(self) -> None:
        assert normalise_term("  Hello   WORLD ") == "hello world"
        assert normalise_term("a") is None and normalise_term(5) is None and normalise_term("x" * 200) == "x" * 80


# --------------------------------------------------------------------------- #
# service
# --------------------------------------------------------------------------- #
class TestRegistration:
    async def test_registering_signs_you_in_with_no_verification_step(self, db) -> None:
        accounts, _clock = service(db)
        user, token, expires = await accounts.register("Ada.Lovelace@Example.com", PASSWORD)
        assert user.email == "ada.lovelace@example.com" and user.display_name == "ada.lovelace"
        assert (await accounts.authenticate(token)) == user
        assert expires > T0 + 29 * 86400  # thirty days

    async def test_each_account_gets_its_own_avatar(self, db) -> None:
        accounts, _clock = service(db)
        a, *_ = await accounts.register("one@example.com", PASSWORD)
        b, *_ = await accounts.register("two@example.com", PASSWORD)
        assert a.avatar_seed != b.avatar_seed
        assert avatar_svg(a.avatar_seed) != avatar_svg(b.avatar_seed)
        assert a.avatar_url == f"/api/v1/avatar/{a.avatar_seed}.svg"
        # stable across sign-ins
        again, *_ = await accounts.login("one@example.com", PASSWORD)
        assert again.avatar_seed == a.avatar_seed

    async def test_duplicate_email_is_refused_case_insensitively(self, db) -> None:
        accounts, _clock = service(db)
        await accounts.register("ada@example.com", PASSWORD)
        with pytest.raises(EmailTaken):
            await accounts.register("ADA@example.com", "another long password")

    async def test_password_is_stored_only_as_a_hash(self, db) -> None:
        accounts, _clock = service(db)
        await accounts.register("ada@example.com", PASSWORD)
        row = await accounts.db.read(lambda c: c.execute("SELECT * FROM users").fetchone())
        assert PASSWORD not in repr(tuple(row)) and row["password_hash"].startswith("scrypt$")

    async def test_tokens_are_stored_hashed(self, db) -> None:
        accounts, _clock = service(db)
        _user, token, _exp = await accounts.register("ada@example.com", PASSWORD)
        stored = await accounts.db.read(lambda c: [r["token_hash"] for r in c.execute("SELECT token_hash FROM auth_tokens")])
        assert token not in stored and len(stored[0]) == 64


class TestSignIn:
    async def test_wrong_password_and_unknown_email_look_the_same(self, db) -> None:
        accounts, _clock = service(db)
        await accounts.register("ada@example.com", PASSWORD)
        with pytest.raises(InvalidCredentials) as wrong:
            await accounts.login("ada@example.com", "not the password")
        with pytest.raises(InvalidCredentials) as unknown:
            await accounts.login("nobody@example.com", "not the password")
        assert str(wrong.value) == str(unknown.value)

    async def test_lockout_after_repeated_failures_then_it_expires(self, db) -> None:
        accounts, clock = service(db)
        await accounts.register("ada@example.com", PASSWORD)
        for _ in range(3):
            with pytest.raises(InvalidCredentials):
                await accounts.login("ada@example.com", "nope nope nope")
        with pytest.raises(AccountLocked) as locked:
            await accounts.login("ada@example.com", PASSWORD)  # even the right password is refused
        assert 0 < int(locked.value.headers["Retry-After"]) <= 600
        clock.now += 601
        user, *_ = await accounts.login("ada@example.com", PASSWORD)
        assert user.email == "ada@example.com"

    async def test_success_clears_the_failure_count(self, db) -> None:
        accounts, _clock = service(db)
        await accounts.register("ada@example.com", PASSWORD)
        for _ in range(2):
            with pytest.raises(InvalidCredentials):
                await accounts.login("ada@example.com", "nope nope nope")
        await accounts.login("ada@example.com", PASSWORD)
        for _ in range(2):
            with pytest.raises(InvalidCredentials):
                await accounts.login("ada@example.com", "nope nope nope")  # fresh count: still not locked
        await accounts.login("ada@example.com", PASSWORD)

    async def test_tokens_expire_and_logout_revokes_immediately(self, db) -> None:
        accounts, clock = service(db)
        _user, token, _exp = await accounts.register("ada@example.com", PASSWORD)
        assert await accounts.authenticate(token) is not None
        await accounts.logout(token)
        assert await accounts.authenticate(token) is None  # not served from the memo
        _user, token2, _exp = await accounts.login("ada@example.com", PASSWORD)
        clock.now += 31 * 86400
        assert await accounts.authenticate(token2) is None

    async def test_only_a_handful_of_sessions_per_account_stay_valid(self, db) -> None:
        accounts, clock = service(db)
        await accounts.register("ada@example.com", PASSWORD)
        tokens = []
        for _ in range(10):
            clock.now += 1
            tokens.append((await accounts.login("ada@example.com", PASSWORD))[1])
        live = [t for t in tokens if await accounts.authenticate(t)]
        assert len(live) <= 8 and tokens[-1] in live

    async def test_garbage_tokens_are_not_users(self, db) -> None:
        accounts, _clock = service(db)
        for token in ("", "x", "a" * 500, "../../etc/passwd"):
            assert await accounts.authenticate(token) is None


class TestHistory:
    async def test_a_play_is_recorded_once_however_often_it_is_sent(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        base = {"type": "play", "client_id": "play-0001", "track_id": pid(1), "duration_ms": 200_000}
        await accounts.record_events(user.id, [{**base, "listened_ms": 20_000}])
        await accounts.record_events(user.id, [{**base, "listened_ms": 120_000}])  # a progress update
        counts = await accounts.record_events(user.id, [{**base, "listened_ms": 60_000}])  # a late duplicate
        assert counts["plays"] == 1
        library = await accounts.library(user.id)
        assert library["stats"]["plays"] == 1
        assert library["history"][0]["listened_ms"] == 120_000  # never goes backwards
        assert library["stats"]["listened_minutes"] == 2

    async def test_full_listens_are_marked_completed(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        await accounts.record_events(user.id, [{"type": "play", "client_id": "play-0002", "track_id": pid(2), "duration_ms": 100_000, "listened_ms": 95_000}])
        row = await accounts.db.read(lambda c: c.execute("SELECT completed FROM plays").fetchone())
        assert row["completed"] == 1

    async def test_likes_toggle_and_searches_accumulate(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        await accounts.record_events(user.id, [
            {"type": "like", "track_id": pid(3)}, {"type": "like", "track_id": pid(3)}, {"type": "like", "track_id": "12345"},
            {"type": "search", "q": "Rayhon"}, {"type": "search", "q": "  rayhon "}, {"type": "search", "q": "ummon"},
        ])
        library = await accounts.library(user.id)
        assert {entry["id"] for entry in library["likes"]} == {pid(3), "12345"}
        assert {(s["q"], s["count"]) for s in library["searches"]} == {("rayhon", 2), ("ummon", 1)}
        await accounts.record_events(user.id, [{"type": "unlike", "track_id": pid(3)}])
        assert {e["id"] for e in (await accounts.library(user.id))["likes"]} == {"12345"}

    async def test_bad_events_are_skipped_and_counted_never_fatal(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        counts = await accounts.record_events(user.id, [
            "not a dict",  # type: ignore[list-item]
            {"type": "play", "client_id": "x", "track_id": pid(1)},  # id too short
            {"type": "play", "client_id": "play-0003", "track_id": "../etc"},  # malformed track id
            {"type": "like", "track_id": "nope"},
            {"type": "search", "q": ""},
            {"type": "mystery"},
            {"type": "play", "client_id": "play-0004", "track_id": pid(4), "duration_ms": "oops", "listened_ms": -5},
        ])
        assert counts["skipped"] == 6 and counts["plays"] == 1
        stored = await accounts.db.read(lambda c: c.execute("SELECT listened_ms, duration_ms FROM plays").fetchone())
        assert (stored["listened_ms"], stored["duration_ms"]) == (0, 0)  # clamped, not rejected

    async def test_events_belong_to_their_owner_only(self, db) -> None:
        accounts, _clock = service(db)
        a, *_ = await accounts.register("a@example.com", PASSWORD)
        b, *_ = await accounts.register("b@example.com", PASSWORD)
        await accounts.record_events(a.id, [{"type": "like", "track_id": pid(5)}])
        assert (await accounts.library(b.id))["likes"] == []

    async def test_the_same_client_id_from_two_users_does_not_collide(self, db) -> None:
        accounts, _clock = service(db)
        a, *_ = await accounts.register("a@example.com", PASSWORD)
        b, *_ = await accounts.register("b@example.com", PASSWORD)
        event = {"type": "play", "client_id": "play-same-id", "track_id": pid(6), "duration_ms": 1000, "listened_ms": 1000}
        await accounts.record_events(a.id, [event])
        await accounts.record_events(b.id, [event])
        assert (await accounts.library(a.id))["stats"]["plays"] == 1 == (await accounts.library(b.id))["stats"]["plays"]

    async def test_a_batch_is_capped(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        events = [{"type": "like", "track_id": str(1000 + i)} for i in range(250)]
        counts = await accounts.record_events(user.id, events)
        assert counts["likes"] == 100

    async def test_sync_merges_a_browser_library_and_is_idempotent(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        snapshot = {
            "likes": [{"id": pid(1), "at": T0 - 100}, {"id": "777", "at": T0 - 50}],
            "history": [{"id": pid(2), "at": T0 - 500, "duration_ms": 200_000, "listened_ms": 190_000}],
            "searches": ["rayhon", "ummon"],
        }
        first = await accounts.sync(user.id, snapshot)
        second = await accounts.sync(user.id, snapshot)
        assert first == second  # play rows, likes and search counts all unchanged by a repeat
        assert len(first["likes"]) == 2 and first["stats"]["plays"] == 1 and len(first["searches"]) == 2
        assert all(s["count"] == 1 for s in first["searches"])
        # a term the account already searched keeps its real count
        await accounts.record_events(user.id, [{"type": "search", "q": "rayhon"}])
        again = await accounts.sync(user.id, snapshot)
        assert {(s["q"], s["count"]) for s in again["searches"]} == {("rayhon", 2), ("ummon", 1)}

    async def test_sync_without_searches_still_answers_with_the_library(self, db) -> None:
        # A browser that has never searched has no search terms to send: the answer
        # must still be the library, not nothing at all.
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        answer = await accounts.sync(user.id, {"likes": [{"id": pid(1), "at": T0 - 100}], "history": [], "searches": []})
        assert answer is not None
        assert len(answer["likes"]) == 1 and answer["searches"] == []

    async def test_event_times_cannot_come_from_the_far_future(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        await accounts.record_events(user.id, [
            {"type": "play", "client_id": "play-future", "track_id": pid(7), "at": (T0 + 10**7) * 1000, "listened_ms": 1000, "duration_ms": 2000},
        ])
        row = await accounts.db.read(lambda c: c.execute("SELECT started_at FROM plays").fetchone())
        assert row["started_at"] <= T0 + 300


class TestAffinity:
    async def _seed_track(self, accounts: AccountService, track_id: str, artist_id: str, artist: str, genre: str) -> None:
        await accounts.db.write(lambda c: c.execute(
            "INSERT INTO tracks(id, source, title, artist, artist_id, duration_ms, genre, art_url, ref, first_seen, last_seen) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (track_id, "x", "t", artist, artist_id, 200000, genre, None, "{}", int(T0), int(T0)),
        ))

    async def test_taste_ranks_what_was_finished_above_what_was_skipped(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        await self._seed_track(accounts, pid(1), "q1", "Loved Artist", "Pop")
        await self._seed_track(accounts, pid(2), "q2", "Skipped Artist", "Metal")
        events = [{"type": "play", "client_id": f"loved-{i:03d}", "track_id": pid(1), "duration_ms": 100_000, "listened_ms": 100_000, "completed": True, "at": T0 - i * 60} for i in range(4)]
        events += [{"type": "play", "client_id": f"skip-{i:03d}", "track_id": pid(2), "duration_ms": 100_000, "listened_ms": 3_000, "at": T0 - i * 60} for i in range(4)]
        events += [{"type": "search", "q": "rayhon"}]
        await accounts.record_events(user.id, events)
        affinity = await accounts.affinity(user.id)
        assert affinity.seed_tracks[0] == pid(1) and pid(2) not in affinity.seed_tracks
        assert affinity.artists[0] == ("q1", "Loved Artist")
        assert affinity.genres == ["Pop"]
        assert "q2" in affinity.skipped_artists
        assert affinity.known == {pid(1), pid(2)}
        assert affinity.terms == ["rayhon"] and not affinity.cold

    async def test_recent_listening_outweighs_old_listening(self, db) -> None:
        accounts, clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        await self._seed_track(accounts, pid(1), "q1", "Old Favourite", "Jazz")
        await self._seed_track(accounts, pid(2), "q2", "New Favourite", "Rock")
        old = [{"type": "play", "client_id": f"old-{i:04d}", "track_id": pid(1), "duration_ms": 1000, "listened_ms": 1000, "completed": True, "at": T0 - 28 * 86400} for i in range(3)]
        new = [{"type": "play", "client_id": f"new-{i:04d}", "track_id": pid(2), "duration_ms": 1000, "listened_ms": 1000, "completed": True, "at": T0 - 3600} for i in range(3)]
        await accounts.record_events(user.id, old + new)
        affinity = await accounts.affinity(user.id)
        assert affinity.seed_tracks[:2] == [pid(2), pid(1)]

    async def test_a_new_listener_is_cold(self, db) -> None:
        accounts, _clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        assert (await accounts.affinity(user.id)).cold

    async def test_prune_removes_expired_tokens_and_year_old_plays(self, db) -> None:
        accounts, clock = service(db)
        user, *_ = await accounts.register("ada@example.com", PASSWORD)
        await accounts.record_events(user.id, [{"type": "play", "client_id": "old-play", "track_id": pid(1), "at": T0 - 29 * 86400, "listened_ms": 1, "duration_ms": 2}])
        clock.now += 400 * 86400
        removed = await accounts.prune()
        assert removed["tokens"] == 1 and removed["plays"] == 1


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #
class TestAccountApi:
    def test_register_returns_a_session_and_the_derived_identity(self, stack: Stack) -> None:
        body = stack.register("Grace.Hopper+cobol@Example.com")
        assert body["token"] and body["expires_at"] > 0
        user = body["user"]
        assert user["email"] == "grace.hopper+cobol@example.com"
        assert user["display_name"] == "grace.hopper"
        assert re.fullmatch(r"/api/v1/avatar/[0-9a-f]{64}\.svg", user["avatar_url"])
        assert "password" not in repr(body).lower().replace("password_", "")

    def test_avatar_is_a_safe_unique_vector_image(self, stack: Stack) -> None:
        a = stack.register("one@example.com")["user"]["avatar_url"]
        b = stack.register("two@example.com")["user"]["avatar_url"]
        ra = stack.client.get(a, headers=stack.headers)
        rb = stack.client.get(b, headers=stack.headers)
        assert ra.status_code == 200 and ra.headers["content-type"].startswith("image/svg+xml")
        assert ra.content != rb.content
        assert "immutable" in ra.headers["cache-control"]
        assert ra.headers["x-content-type-options"] == "nosniff" and "default-src 'none'" in ra.headers["content-security-policy"]
        root = ET.fromstring(ra.content)  # well-formed XML
        assert root.tag.endswith("svg")
        text = ra.text.lower()
        for unsafe in ("<script", "onload", "onclick", "javascript:", "http://", "https://", "<image", "<foreignobject"):
            if unsafe in ("http://", "https://"):
                assert unsafe not in text.replace("http://www.w3.org/2000/svg", "")
            else:
                assert unsafe not in text
        assert stack.client.get(a, headers=stack.headers).content == ra.content  # deterministic

    def test_avatar_seed_is_validated(self, stack: Stack) -> None:
        assert not valid_seed("../x") and not valid_seed("a" * 10) and valid_seed("a" * 64)
        for bad in ("zz", "..%2Fetc", "G" * 64, "a" * 200):
            assert stack.client.get(f"/api/v1/avatar/{bad}.svg", headers=stack.headers).status_code == 404

    def test_duplicate_email_is_a_409_with_its_own_code(self, stack: Stack) -> None:
        stack.register("ada@example.com")
        response = stack.client.post("/api/v1/auth/register", json={"email": "ADA@example.com", "password": "another long password"}, headers=stack.headers)
        assert response.status_code == 409 and response.json()["error"]["code"] == "email_taken"

    @pytest.mark.parametrize(
        "payload",
        [
            {"email": "nope", "password": PASSWORD},
            {"email": "a@example.com", "password": "short"},
            {"email": "a@example.com"},
            {"email": "a@example.com", "password": PASSWORD, "phone": "+998901234567"},  # no phone numbers
            {"email": "a@example.com", "password": PASSWORD, "provider": "google"},  # no social sign-in
            {"email": "a@example.com", "password": PASSWORD, "verify": True},
        ],
    )
    def test_only_email_and_password_are_accepted(self, stack: Stack, payload: dict[str, Any]) -> None:
        response = stack.client.post("/api/v1/auth/register", json=payload, headers=stack.headers)
        assert response.status_code == 400, response.text

    def test_login_logout_and_me(self, stack: Stack) -> None:
        stack.register("ada@example.com")
        login = stack.client.post("/api/v1/auth/login", json={"email": "ADA@example.com", "password": PASSWORD}, headers=stack.headers)
        assert login.status_code == 200
        token = login.json()["token"]
        me = stack.client.get("/api/v1/me", headers=stack.auth(token))
        assert me.status_code == 200 and me.json()["user"]["display_name"] == "ada"
        assert me.json()["library"]["stats"] == {"plays": 0, "listened_minutes": 0, "likes": 0}
        assert stack.client.post("/api/v1/auth/logout", headers=stack.auth(token)).json() == {"ok": True}
        assert stack.client.get("/api/v1/me", headers=stack.auth(token)).status_code == 401

    def test_credential_failures_never_use_the_session_error_codes(self, stack: Stack) -> None:
        """The web client refreshes its anonymous session only on ``session_*`` codes;
        a wrong password must not trigger that refresh loop."""
        stack.register("ada@example.com")
        wrong = stack.client.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": "wrong wrong wrong"}, headers=stack.headers)
        assert wrong.status_code == 401 and wrong.json()["error"]["code"] == "invalid_credentials"
        anon = stack.client.get("/api/v1/me", headers=stack.headers)
        assert anon.status_code == 401 and anon.json()["error"]["code"] == "auth_required"
        bad = stack.client.get("/api/v1/me", headers=stack.auth("not-a-token"))
        assert bad.status_code == 401 and bad.json()["error"]["code"] == "auth_invalid"
        no_session = stack.client.get("/api/v1/me")
        assert no_session.json()["error"]["code"] == "session_required"

    def test_lockout_is_a_429_with_retry_after(self, stack: Stack) -> None:
        stack.register("ada@example.com")
        for _ in range(4):
            stack.client.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": "wrong wrong wrong"}, headers=stack.headers)
        locked = stack.client.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": PASSWORD}, headers=stack.headers)
        assert locked.status_code == 429 and locked.json()["error"]["code"] == "account_locked"
        assert int(locked.headers["retry-after"]) > 0

    def test_error_bodies_do_not_leak_internals(self, stack: Stack) -> None:
        responses = [
            stack.client.post("/api/v1/auth/login", json={"email": "ghost@example.com", "password": "whatever long"}, headers=stack.headers),
            stack.client.post("/api/v1/auth/register", json={"email": "x"}, headers=stack.headers),
            stack.client.get("/api/v1/me", headers=stack.auth("bad")),
        ]
        for response in responses:
            blob = response.text.lower()
            for leak in ("traceback", "sqlite", "scrypt", "select ", "file \"", "pydantic"):
                assert leak not in blob

    def test_events_and_library_round_trip_over_http(self, stack: Stack) -> None:
        token = stack.register("ada@example.com")["token"]
        batch = {"events": [
            {"type": "play", "client_id": "play-http-1", "track_id": pid(1), "duration_ms": 180_000, "listened_ms": 90_000},
            {"type": "like", "track_id": pid(1)},
            {"type": "search", "q": "rayhon"},
            {"type": "bogus"},
        ]}
        response = stack.client.post("/api/v1/me/events", json=batch, headers=stack.auth(token))
        assert response.status_code == 200
        assert response.json() == {"plays": 1, "likes": 1, "searches": 1, "skipped": 1}
        library = stack.client.get("/api/v1/me", headers=stack.auth(token)).json()["library"]
        assert library["stats"] == {"plays": 1, "listened_minutes": 1, "likes": 1}
        assert library["history"][0]["id"] == pid(1) and library["searches"][0]["q"] == "rayhon"

    def test_events_require_sign_in_and_cap_the_batch(self, stack: Stack) -> None:
        assert stack.client.post("/api/v1/me/events", json={"events": []}, headers=stack.headers).status_code == 401
        token = stack.register("ada@example.com")["token"]
        too_many = {"events": [{"type": "search", "q": f"term {i}"} for i in range(101)]}
        assert stack.client.post("/api/v1/me/events", json=too_many, headers=stack.auth(token)).status_code == 400

    def test_sync_over_http(self, stack: Stack) -> None:
        token = stack.register("ada@example.com")["token"]
        snapshot = {"likes": [{"id": pid(9), "at": 1_790_000_000}], "history": [], "searches": ["ummon"]}
        library = stack.client.post("/api/v1/me/sync", json=snapshot, headers=stack.auth(token)).json()
        assert [e["id"] for e in library["likes"]] == [pid(9)] and library["searches"][0]["q"] == "ummon"

    def test_a_signed_in_search_is_remembered_and_shapes_recommendations(self, stack: Stack) -> None:
        stack.discovery.search_data["rayhon"] = [dtrack("9001", "Rayhon", "Sevgi")]
        stack.discovery.search_data["rayhon"] += [dtrack(str(9100 + i), f"R{i}", f"Tune {i}") for i in range(5)]
        token = stack.register("ada@example.com")["token"]
        for _ in range(2):
            ok = stack.client.get("/api/v1/search?q=Rayhon", headers=stack.auth(token))
            assert ok.status_code == 200
        library = stack.client.get("/api/v1/me", headers=stack.auth(token)).json()["library"]
        assert library["searches"] == [{"q": "rayhon", "count": 2}]
        recs = stack.client.get("/api/v1/recommendations?limit=10", headers=stack.auth(token)).json()
        assert len(recs["items"]) >= 5  # the search term became a signal

    def test_anonymous_search_stores_nothing(self, stack: Stack) -> None:
        stack.discovery.search_data["x"] = [dtrack("9001", "X", "Y")]
        assert stack.client.get("/api/v1/search?q=x", headers=stack.headers).status_code == 200
        count = stack.services.db.read_sync(lambda c: c.execute("SELECT COUNT(*) AS n FROM search_terms").fetchone()["n"])
        assert count == 0

    def test_a_stale_account_token_never_breaks_browsing(self, stack: Stack) -> None:
        stack.discovery.search_data["x"] = [dtrack("9001", "X", "Y")]
        response = stack.client.get("/api/v1/search?q=x", headers=stack.auth("expired-or-garbage"))
        assert response.status_code == 200 and response.json()["items"]

    def test_update_profile_display_name_and_avatar_over_http(self, stack: Stack) -> None:
        reg = stack.register("ada.lovelace@example.com")
        token = reg["token"]
        # Prime the auth token memo with a GET /me before updating.
        initial = stack.client.get("/api/v1/me", headers=stack.auth(token)).json()["user"]
        assert initial["display_name"] == "ada.lovelace"

        new_seed = "a" * 64
        updated = stack.client.patch(
            "/api/v1/me",
            json={"display_name": "  Ada   Lovelace  ", "avatar_seed": new_seed},
            headers=stack.auth(token),
        )
        assert updated.status_code == 200
        body = updated.json()
        assert body["display_name"] == "Ada Lovelace"
        assert body["avatar_url"] == f"/api/v1/avatar/{new_seed}.svg"
        assert body["email"] == "ada.lovelace@example.com"

        # Immediately reflected on GET /api/v1/me (memo invalidated/updated).
        after = stack.client.get("/api/v1/me", headers=stack.auth(token)).json()["user"]
        assert after["display_name"] == "Ada Lovelace"
        assert after["avatar_url"] == f"/api/v1/avatar/{new_seed}.svg"

    def test_update_profile_validation_and_auth(self, stack: Stack) -> None:
        assert stack.client.patch("/api/v1/me", json={"display_name": "Ada"}, headers=stack.headers).status_code == 401
        token = stack.register("ada@example.com")["token"]
        assert stack.client.patch("/api/v1/me", json={}, headers=stack.auth(token)).status_code == 400
        assert stack.client.patch("/api/v1/me", json={"display_name": "   "}, headers=stack.auth(token)).status_code == 400
        assert stack.client.patch("/api/v1/me", json={"display_name": "x" * 49}, headers=stack.auth(token)).status_code == 400
        assert stack.client.patch("/api/v1/me", json={"display_name": "Ada\nLovelace"}, headers=stack.auth(token)).status_code == 400
        assert stack.client.patch("/api/v1/me", json={"avatar_seed": "not-hex"}, headers=stack.auth(token)).status_code == 400
        assert stack.client.patch("/api/v1/me", json={"email": "other@example.com"}, headers=stack.auth(token)).status_code == 400

    def test_cors_preflight_allows_patch_for_profile_edits(self, stack: Stack) -> None:
        from fastapi.testclient import TestClient
        from src.core.config import Settings
        from src.core.cors import CorsMiddleware

        cfg = Settings(
            session_secret="cors-test-secret",
            allowed_origins=("https://auralis.example.test",),
            enforce_origin=True,
        )
        cors_client = TestClient(CorsMiddleware(stack.app, settings=cfg))
        preflight = cors_client.options(
            "/api/v1/me",
            headers={"Origin": "https://auralis.example.test", "Access-Control-Request-Method": "PATCH"},
        )
        assert preflight.status_code == 204
        assert "PATCH" in preflight.headers.get("access-control-allow-methods", "")


def test_pid_helper_matches_the_id_shape() -> None:
    assert re.fullmatch(r"p[0-9a-f]{16}", pid(1))
