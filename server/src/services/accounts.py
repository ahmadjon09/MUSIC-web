"""Accounts, listening history, likes and search patterns.

Email and password only: no phone numbers, no social sign-in, no verification
step. Registering is signing in.

Design choices, each of which is a thing that is easy to get wrong:

* **Passwords** are hashed with scrypt (stdlib, memory-hard) and a per-user salt,
  in a thread so the event loop keeps serving audio while a login hashes.
* **Tokens** are 256 random bits. Only their SHA-256 is stored, so a leaked
  database file does not leak sessions. They live 30 days and are checked against
  a 60-second memo so a busy listener costs one database read a minute, not one
  per request. Logging out clears the memo at once.
* **Unknown emails cost the same as wrong passwords**: a dummy hash is verified,
  so response time does not reveal which addresses are registered.
* **Lockout**: five failures per address in 15 minutes locks that address for the
  rest of the window. Per-IP rate limiting is applied in the routes.
* **Play events are idempotent.** Each play carries a client-generated id; a retry
  or a progress update with the same id updates the row instead of adding one.
* **The avatar seed** is a hash over the random user id *and* the email. It is
  stable and unique, and it cannot be used to test whether an email is registered
  (a plain hash of the address could). A listener who uploads a photo has it instead
  (see ``services/profile_photo.py``); until then the generated vector is shown.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import logging
import os
import re
import secrets
import sqlite3
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from ..core.config import Settings, get_settings
from ..core.db import Database
from ..core.errors import (
    AccountLocked,
    AuthInvalid,
    EmailTaken,
    InvalidCredentials,
    InvalidRequest,
)
from .avatar import valid_seed
from .catalog.ids import validate_track_id
from .profile_photo import PhotoRejected, PhotoStore, parse_crop, photo_url, render

log = logging.getLogger("auralis.accounts")

_EMAIL = re.compile(r"^[A-Za-z0-9._%+\-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$")
_CLIENT_ID = re.compile(r"[A-Za-z0-9_\-:]{6,72}")
_CONTEXT = re.compile(r"[a-z0-9:_\-]{1,24}")
_WEAK = frozenset(
    {"password", "password1", "12345678", "123456789", "1234567890", "qwertyui", "qwerty123", "iloveyou", "11111111", "abcd1234"}
)

#: An account row plus the version of its uploaded photo, when it has one.
USER_SELECT = (
    "SELECT u.*, p.digest AS photo_digest, p.uploaded_at AS photo_at, a.role, a.banned "
    "FROM users u LEFT JOIN profile_photo p ON p.user_id = u.id LEFT JOIN account_access a ON a.user_id=u.id "
)

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2**14, 8, 1
MAX_BATCH = 100
MAX_MS = 6 * 3600 * 1000
HOUR = 3600


# --------------------------------------------------------------------------- #
# value types
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class User:
    id: str
    email: str
    display_name: str
    avatar_seed: str
    created_at: int
    #: The uploaded photo's version, or ``None`` while the generated avatar is shown.
    photo: str | None = None
    photo_at: int = 0
    role: str = "user"
    banned: bool = False

    @property
    def avatar_url(self) -> str:
        """The photo when there is one, else the generated vector avatar."""
        return self.photo_url("md") or f"/api/v1/avatar/{self.avatar_seed}.svg"

    def photo_url(self, size: str = "md") -> str | None:
        return photo_url(self.id, self.photo, size)

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "role": self.role,
            "email": self.email,
            "display_name": self.display_name,
            "avatar_url": self.avatar_url,
            "has_photo": bool(self.photo),
            "avatar_style": "photo" if self.photo else "generated",
            "created_at": self.created_at,
        }


@dataclass
class Affinity:
    """What a listener keeps coming back to, ranked, for the recommender."""

    seed_tracks: list[str] = field(default_factory=list)
    artists: list[tuple[str, str]] = field(default_factory=list)  # (artist_id, name)
    genres: list[str] = field(default_factory=list)  # free-text genre labels
    terms: list[str] = field(default_factory=list)
    known: set[str] = field(default_factory=set)  # every track already played or liked
    skipped_artists: set[str] = field(default_factory=set)

    @property
    def cold(self) -> bool:
        return not (self.seed_tracks or self.artists or self.genres or self.terms)


# --------------------------------------------------------------------------- #
# pure helpers (unit-tested directly)
# --------------------------------------------------------------------------- #
def normalise_email(email: str) -> str:
    value = (email or "").strip().lower()
    if len(value) > 254 or not _EMAIL.fullmatch(value):
        raise InvalidRequest("Enter a valid email address.")
    return value


def check_password(password: str, email: str = "") -> None:
    if not isinstance(password, str) or not 8 <= len(password) <= 128:
        raise InvalidRequest("Use a password of 8 to 128 characters.")
    lowered = password.lower()
    if lowered in _WEAK or (email and lowered == email.split("@", 1)[0]):
        raise InvalidRequest("That password is too easy to guess. Choose another.")


def display_name_from_email(email: str) -> str:
    """The email prefix: ``alex.k+news@example.com`` -> ``alex.k``."""
    local = email.split("@", 1)[0]
    local = local.split("+", 1)[0] or local
    name = local.strip(" .-_")[:32]
    return name or "listener"


MAX_DISPLAY_NAME = 48


def normalise_display_name(raw: str) -> str:
    """Clean and validate a user-chosen display name (1-48 printable characters)."""
    if not isinstance(raw, str):
        raise InvalidRequest("Enter a display name of 1 to 48 characters.", detail={"field": "display_name"})
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise InvalidRequest("Display name cannot contain control characters.", detail={"field": "display_name"})
    clean = " ".join(raw.split())
    if not 1 <= len(clean) <= MAX_DISPLAY_NAME:
        raise InvalidRequest(
            f"Enter a display name of 1 to {MAX_DISPLAY_NAME} characters.",
            detail={"field": "display_name"},
        )
    return clean


def normalise_avatar_seed(raw: str) -> str:
    seed = (raw or "").strip().lower()
    if not valid_seed(seed):
        raise InvalidRequest("Choose a valid avatar.", detail={"field": "avatar_seed"})
    return seed


def make_avatar_seed(user_id: str, email: str) -> str:
    return hashlib.sha256(f"avatar|{user_id}|{email}".encode()).hexdigest()


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(
        password.encode(), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=32, maxmem=64 * 1024 * 1024
    )
    b64 = lambda raw: base64.b64encode(raw).decode()  # noqa: E731
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${b64(salt)}${b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt, digest = stored.split("$")
        if scheme != "scrypt":
            return False
        expected = base64.b64decode(digest)
        actual = hashlib.scrypt(
            password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p),
            dklen=len(expected), maxmem=64 * 1024 * 1024,
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


_DUMMY_HASH: str | None = None


def _dummy_hash() -> str:
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password("dummy-password-for-timing")
    return _DUMMY_HASH


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _clamp(value: Any, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return low
    return max(low, min(high, number))


def _event_time(value: Any, now: float) -> int:
    """Seconds since the epoch; accepts milliseconds; never from the far future or past."""
    try:
        stamp = float(value)
    except (TypeError, ValueError):
        return int(now)
    if stamp > 1e11:
        stamp /= 1000.0
    return int(max(now - 30 * 86400, min(now + 300, stamp)))


def normalise_term(term: Any) -> str | None:
    if not isinstance(term, str):
        return None
    value = " ".join(term.lower().split())[:80]
    return value if len(value) >= 2 else None


def play_weight(listened_ms: int, duration_ms: int, completed: bool) -> float:
    """How strongly one play says "I like this": 1 for a full listen, negative for a skip."""
    if completed:
        return 1.0
    if duration_ms <= 0:
        return 0.35 if listened_ms > 30_000 else 0.0
    ratio = min(1.0, listened_ms / duration_ms)
    if ratio < 0.15:
        return -0.4
    return ratio**1.5


# --------------------------------------------------------------------------- #
# service
# --------------------------------------------------------------------------- #
class AccountService:
    def __init__(
        self,
        db: Database,
        settings: Settings | None = None,
        *,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.db = db
        self.settings = settings or get_settings()
        self._clock = clock
        self.photos = PhotoStore.from_settings(self.settings)
        #: The durable copy of accounts and their library (off unless configured). Set by
        #: the app factory; every write here reports what changed so it can be sent.
        self.mirror: Any = None
        self._failures: dict[str, list[float]] = {}
        self._memo: dict[str, tuple[User, int, float]] = {}  # digest -> (user, expires, cached_at)

    # ------------------------------------------------------------------ lockout
    def _locked_for(self, email: str) -> int:
        window = self.settings.auth_lockout_seconds
        now = self._clock()
        recent = [t for t in self._failures.get(email, []) if now - t < window]
        if recent:
            self._failures[email] = recent
        else:
            self._failures.pop(email, None)
        if len(recent) >= self.settings.auth_lockout_failures:
            return max(1, int(window - (now - recent[0])))
        return 0

    def _note_failure(self, email: str) -> None:
        self._failures.setdefault(email, []).append(self._clock())
        if len(self._failures) > 20_000:  # memory guard against address churn
            self._failures.clear()

    # ------------------------------------------------------------------ tokens
    def _issue_token(
        self, conn: sqlite3.Connection, user_id: str, now: int, label: str, device: str = ""
    ) -> tuple[str, int]:
        token = secrets.token_urlsafe(32)
        expires = now + self.settings.auth_token_ttl_days * 86400
        conn.execute(
            "INSERT INTO auth_tokens(token_hash, user_id, created_at, expires_at, last_used_at, label, device) "
            "VALUES (?,?,?,?,?,?,?)",
            (token_digest(token), user_id, now, expires, now, label[:60], device[:64]),
        )
        # One device holds one live sign-in: signing in again on the same phone replaces
        # the token there, while a second phone stays signed in. Something that does not
        # name a device is a script or a stale client, and those are capped separately.
        if device:
            conn.execute(
                "DELETE FROM auth_tokens WHERE user_id = ? AND device = ? AND token_hash != ?",
                (user_id, device[:64], token_digest(token)),
            )
        conn.execute(
            "DELETE FROM auth_tokens WHERE user_id = ? AND device = '' AND token_hash NOT IN "
            "(SELECT token_hash FROM auth_tokens WHERE user_id = ? AND device = '' ORDER BY last_used_at DESC LIMIT 4)",
            (user_id, user_id),
        )
        # Whatever happens, an account never carries more than a dozen live tokens; a
        # forgotten install must not be able to keep a listener out of their own account.
        conn.execute(
            "DELETE FROM auth_tokens WHERE user_id = ? AND token_hash NOT IN "
            "(SELECT token_hash FROM auth_tokens WHERE user_id = ? ORDER BY last_used_at DESC LIMIT 12)",
            (user_id, user_id),
        )
        return token, expires

    @staticmethod
    def _user(row: sqlite3.Row) -> User:
        keys = row.keys()
        return User(
            role=(row["role"] or "user") if "role" in keys else "user",
            banned=bool(row["banned"]) if "banned" in keys else False,
            id=row["id"], email=row["email"], display_name=row["display_name"],
            avatar_seed=row["avatar_seed"], created_at=int(row["created_at"]),
            photo=(row["photo_digest"] if "photo_digest" in keys else None),
            photo_at=int(row["photo_at"] or 0) if "photo_at" in keys else 0,
        )

    # ------------------------------------------------------------------ credentials
    async def register(
        self, email: str, password: str, *, label: str = "", device: str = "",
        display_name: str | None = None, terms_accepted: bool | None = None,
    ) -> tuple[User, str, int]:
        if terms_accepted is False or (display_name is not None and terms_accepted is not True):
            raise InvalidRequest("Accept the Terms of Service and Privacy Policy.")
        name = normalise_display_name(display_name) if display_name is not None else None
        email = normalise_email(email)
        check_password(password, email)
        stored = await asyncio.to_thread(hash_password, password)
        user_id = secrets.token_hex(8)
        now = int(self._clock())
        user = User(
            id=user_id, email=email, display_name=name or display_name_from_email(email),
            avatar_seed=make_avatar_seed(user_id, email), created_at=now,
        )

        def tx(conn: sqlite3.Connection) -> tuple[str, int]:
            try:
                conn.execute(
                    "INSERT INTO users(id, email, display_name, password_hash, avatar_seed, created_at, last_login_at) "
                    "VALUES (?,?,?,?,?,?,?)",
                    (user.id, user.email, user.display_name, stored, user.avatar_seed, now, now),
                )
            except sqlite3.IntegrityError as exc:
                raise EmailTaken("An account with this email already exists. Sign in instead.") from exc
            if terms_accepted:
                conn.execute("INSERT INTO account_consent(user_id, version, accepted_at) VALUES (?,?,?)", (user.id, "2026-11", now))
            return self._issue_token(conn, user.id, now, label, device)

        token, expires = await self.db.write(tx)
        # The account and its first sign-in travel together: a restored Space has to keep
        # the browser that registered signed in.
        self._mirrored(("user", user.id), ("tokens", user.id))
        if terms_accepted:
            self._mirrored(("documents", user.id))
        return user, token, expires

    async def login(
        self, email: str, password: str, *, label: str = "", device: str = ""
    ) -> tuple[User, str, int]:
        try:
            email = normalise_email(email)
        except InvalidRequest:
            email = (email or "").strip().lower()[:254]
        locked = self._locked_for(email)
        if locked:
            raise AccountLocked(locked)
        row = await self.db.read(
            lambda c: c.execute(f"{USER_SELECT} WHERE u.email = ?", (email,)).fetchone()
        )
        candidate = row["password_hash"] if row is not None else _dummy_hash()
        ok = await asyncio.to_thread(verify_password, password or "", candidate)
        if row is None or not ok:
            self._note_failure(email)
            raise InvalidCredentials("That email and password do not match.")
        if row["banned"]:
            from ..core.errors import AppError
            raise AppError("This account has been suspended.", status=403, code="account_banned")
        self._failures.pop(email, None)
        now = int(self._clock())
        user = self._user(row)

        def tx(conn: sqlite3.Connection) -> tuple[str, int]:
            conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now, user.id))
            return self._issue_token(conn, user.id, now, label, device)

        token, expires = await self.db.write(tx)
        self._mirrored(("user", user.id), ("tokens", user.id))
        return user, token, expires

    async def update_profile(
        self,
        user_id: str,
        *,
        display_name: str | None = None,
        avatar_seed: str | None = None,
    ) -> User:
        """Update the listener's display name and/or generated avatar seed."""
        updates: dict[str, str] = {}
        if display_name is not None:
            updates["display_name"] = normalise_display_name(display_name)
        if avatar_seed is not None:
            updates["avatar_seed"] = normalise_avatar_seed(avatar_seed)
        if not updates:
            raise InvalidRequest("Choose a display name or avatar to update.")

        def tx(conn: sqlite3.Connection) -> User | None:
            columns = ", ".join(f"{col} = ?" for col in updates)
            cur = conn.execute(
                f"UPDATE users SET {columns} WHERE id = ?",
                (*updates.values(), user_id),
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(f"{USER_SELECT} WHERE u.id = ?", (user_id,)).fetchone()
            return self._user(row) if row is not None else None

        updated = await self.db.write(tx)
        if updated is None:
            raise AuthInvalid("Sign in again to continue.")
        for digest, (cached_user, expires, cached_at) in list(self._memo.items()):
            if cached_user.id == user_id:
                self._memo[digest] = (updated, expires, cached_at)
        self._mirrored(("user", user_id))
        return updated

    async def delete_account(self, user_id: str, password: str) -> bool:
        """Erase an account and everything stored with it, after re-checking the password.

        The user row owns its sign-ins, plays, likes and search terms through
        ``ON DELETE CASCADE``, so one delete removes them all. A wrong password counts
        toward the same lockout as a failed sign-in: deleting is the one thing a
        stolen token must not be able to do on its own.
        """
        row = await self.db.read(
            lambda c: c.execute(f"{USER_SELECT} WHERE u.id = ?", (user_id,)).fetchone()
        )
        if row is None:
            return False
        email = row["email"]
        locked = self._locked_for(email)
        if locked:
            raise AccountLocked(locked)
        if not await asyncio.to_thread(verify_password, password or "", row["password_hash"]):
            self._note_failure(email)
            raise InvalidCredentials("That password does not match.")
        self._failures.pop(email, None)

        def tx(conn: sqlite3.Connection) -> None:
            conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
            conn.execute(
                "INSERT INTO mirror_deleted_user(user_id, at) VALUES (?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET at = excluded.at",
                (user_id, int(self._clock())),
            )

        await self.db.write(tx)
        self._mirrored(("delete", user_id))
        await asyncio.to_thread(self.photos.delete, user_id)
        # Authentications remembered in memory must not outlive the account.
        self._memo = {digest: memo for digest, memo in self._memo.items() if memo[0].id != user_id}
        log.info("account deleted", extra={"extra_fields": {"user": user_id}})
        return True

    async def authenticate(self, token: str) -> User | None:
        if not token or len(token) > 200:
            return None
        digest = token_digest(token)
        now = self._clock()
        row = await self.db.read(
            lambda c: c.execute(
                "SELECT u.*, p.digest AS photo_digest, p.uploaded_at AS photo_at, a.role, a.banned, "
                "t.expires_at AS t_expires, t.last_used_at AS t_used "
                "FROM auth_tokens t JOIN users u ON u.id = t.user_id "
                "LEFT JOIN profile_photo p ON p.user_id = u.id LEFT JOIN account_access a ON a.user_id=u.id WHERE t.token_hash = ?",
                (digest,),
            ).fetchone()
        )
        if row is None or bool(row["banned"]) or int(row["t_expires"]) <= now:
            self._memo.pop(digest, None)
            return None
        user = self._user(row)
        if now - int(row["t_used"]) > HOUR:
            await self.db.write(
                lambda c: c.execute("UPDATE auth_tokens SET last_used_at = ? WHERE token_hash = ?", (int(now), digest))
            )
        if len(self._memo) > 5000:
            self._memo.clear()
        self._memo[digest] = (user, int(row["t_expires"]), now)
        return user

    async def fresh(self, user_id: str) -> User | None:
        """The account as stored now, with its photo version. Used after a photo change."""
        row = await self.db.read(
            lambda c: c.execute(f"{USER_SELECT} WHERE u.id = ?", (user_id,)).fetchone()
        )
        return self._user(row) if row is not None else None

    async def set_photo(self, user_id: str, data: bytes, *, crop_x: object = None,
                        crop_y: object = None, crop_side: object = None) -> User:
        """Store a new profile photo for an account and return the account as it is now.

        The image is decoded, cropped and re-encoded off the event loop. Every failure is
        an ``InvalidRequest`` with a sentence worth showing: too big, not an image, too
        small, unreadable.
        """
        store = self.photos
        try:
            rendered, digest = await asyncio.to_thread(
                render, data, parse_crop(crop_x, crop_y, crop_side)
            )
        except PhotoRejected as exc:
            raise InvalidRequest(exc.message, detail={"field": "photo"}) from exc

        def tx(conn: sqlite3.Connection) -> None:
            conn.execute(
                "INSERT INTO profile_photo(user_id, digest, uploaded_at) VALUES (?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET digest = excluded.digest, uploaded_at = excluded.uploaded_at",
                (user_id, digest, int(self._clock())),
            )

        try:
            await asyncio.to_thread(store.save, user_id, rendered, digest)
        except OSError as exc:
            log.warning("profile photo could not be written", extra={"extra_fields": {"user": user_id}})
            raise InvalidRequest("That photo could not be saved. Try again in a moment.") from exc
        await self.db.write(tx)
        user = await self.fresh(user_id)
        if user is None:  # pragma: no cover - the account was deleted mid-upload
            await asyncio.to_thread(store.delete, user_id)
            raise AuthInvalid("Sign in again to continue.")
        self._replace_memo(user)
        self._mirrored(("photo", user_id), ("user", user_id))
        log.info("profile photo updated", extra={"extra_fields": {"user": user_id}})
        return user

    async def clear_photo(self, user_id: str) -> User:
        """Go back to the generated vector avatar and remove the stored files."""

        def tx(conn: sqlite3.Connection) -> None:
            conn.execute("DELETE FROM profile_photo WHERE user_id = ?", (user_id,))

        await self.db.write(tx)
        await asyncio.to_thread(self.photos.delete, user_id)
        user = await self.fresh(user_id)
        if user is None:  # pragma: no cover
            raise AuthInvalid("Sign in again to continue.")
        self._replace_memo(user)
        self._mirrored(("photo", user_id))
        log.info("profile photo removed", extra={"extra_fields": {"user": user_id}})
        return user

    def _mirrored(self, *jobs: tuple[str, str]) -> None:
        """Queue what a write changed. Never raises: the local database already has it."""
        if self.mirror is None:
            return
        try:
            self.mirror.queue_many(jobs)
        except Exception:  # noqa: BLE001 - a queue failure must not fail the write
            log.warning("could not queue a change for the durable copy")

    def _replace_memo(self, user: User) -> None:
        for digest, (cached, expires, cached_at) in list(self._memo.items()):
            if cached.id == user.id:
                self._memo[digest] = (user, expires, cached_at)

    async def require(self, token: str) -> User:
        user = await self.authenticate(token)
        if user is None:
            raise AuthInvalid("Your sign-in expired. Please sign in again.")
        return user

    async def logout(self, token: str) -> None:
        digest = token_digest(token)
        memo = self._memo.pop(digest, None)
        row = await self.db.read(
            lambda c: c.execute("SELECT user_id FROM auth_tokens WHERE token_hash = ?", (digest,)).fetchone()
        )
        await self.db.write(lambda c: c.execute("DELETE FROM auth_tokens WHERE token_hash = ?", (digest,)))
        owner = (memo[0].id if memo else None) or (row["user_id"] if row is not None else None)
        if owner:
            self._mirrored(("tokens", owner))

    # ------------------------------------------------------------------ events
    async def record_events(self, user_id: str, events: list[dict[str, Any]]) -> dict[str, int]:
        """Apply a batch of play / like / search events in order. Bad events are skipped."""
        now = self._clock()
        ops: list[tuple[str, tuple[Any, ...]]] = []
        counts = {"plays": 0, "likes": 0, "searches": 0, "skipped": 0}
        for event in events[:MAX_BATCH]:
            if not isinstance(event, dict):
                counts["skipped"] += 1
                continue
            kind = event.get("type")
            try:
                if kind == "play":
                    op = self._play_op(user_id, event, now)
                    counts["plays"] += 1
                elif kind in ("like", "unlike"):
                    op = self._like_op(user_id, event, now, liked=(kind == "like" and event.get("liked", True) is not False))
                    counts["likes"] += 1
                elif kind == "search":
                    term = normalise_term(event.get("q"))
                    if term is None:
                        raise ValueError("empty search")
                    op = ("search", (user_id, term, int(now)))
                    counts["searches"] += 1
                else:
                    raise ValueError("unknown event")
            except (ValueError, InvalidRequest):
                counts["skipped"] += 1
                continue
            except Exception as exc:  # noqa: BLE001 - validate_track_id raises NotFound
                if getattr(exc, "status", None) == 404:
                    counts["skipped"] += 1
                    continue
                raise
            ops.append(op)
        if ops:
            def apply(conn: sqlite3.Connection) -> set[str]:
                self._apply(conn, ops)
                # Remember every track liked here, so a later removal can be told apart
                # from a track this device never had (see services/mirror.py).
                for name, args in ops:
                    if name == "like":
                        conn.execute(
                            "INSERT OR IGNORE INTO mirror_like_seen(user_id, track_id) VALUES (?,?)", args[:2]
                        )
                return {args[0] for name, args in ops if name in ("play", "like", "unlike", "search", "search_seen")}

            touched = await self.db.write(apply)
            kinds = {name for name, _args in ops}
            jobs: list[tuple[str, str]] = []
            for user_id_touched in touched:
                if kinds & {"play"}:
                    jobs.append(("plays", user_id_touched))
                if kinds & {"like", "unlike"}:
                    jobs.append(("likes", user_id_touched))
                if kinds & {"search", "search_seen"}:
                    jobs.append(("searches", user_id_touched))
            self._mirrored(*jobs)
        return counts

    @staticmethod
    def _play_op(user_id: str, event: dict[str, Any], now: float) -> tuple[str, tuple[Any, ...]]:
        client_id = str(event.get("client_id") or "")
        if not _CLIENT_ID.fullmatch(client_id):
            raise ValueError("bad client id")
        track_id = validate_track_id(str(event.get("track_id") or ""))
        duration = _clamp(event.get("duration_ms"), 0, MAX_MS)
        listened = _clamp(event.get("listened_ms"), 0, MAX_MS)
        completed = bool(event.get("completed")) or (duration > 0 and listened >= duration * 0.9)
        context = str(event.get("context") or "")
        context = context if _CONTEXT.fullmatch(context) else ""
        started = _event_time(event.get("at"), now)
        return ("play", (user_id, client_id, track_id, started, listened, duration, int(completed), context))

    @staticmethod
    def _like_op(user_id: str, event: dict[str, Any], now: float, *, liked: bool) -> tuple[str, tuple[Any, ...]]:
        track_id = validate_track_id(str(event.get("track_id") or ""))
        stamp = _event_time(event.get("at"), now)
        return ("like" if liked else "unlike", (user_id, track_id, stamp))

    @staticmethod
    def _apply(conn: sqlite3.Connection, ops: list[tuple[str, tuple[Any, ...]]]) -> None:
        for name, args in ops:
            if name == "play":
                conn.execute(
                    "INSERT INTO plays(user_id, client_id, track_id, started_at, listened_ms, duration_ms, completed, context) "
                    "VALUES (?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(user_id, client_id) DO UPDATE SET "
                    "listened_ms = MAX(listened_ms, excluded.listened_ms), "
                    "duration_ms = MAX(duration_ms, excluded.duration_ms), "
                    "completed = MAX(completed, excluded.completed)",
                    args,
                )
            elif name == "like":
                conn.execute("INSERT OR IGNORE INTO likes(user_id, track_id, created_at) VALUES (?,?,?)", args)
            elif name == "unlike":
                conn.execute("DELETE FROM likes WHERE user_id = ? AND track_id = ?", args[:2])
            elif name == "search":
                conn.execute(
                    "INSERT INTO search_terms(user_id, term, count, last_at) VALUES (?,?,1,?) "
                    "ON CONFLICT(user_id, term) DO UPDATE SET count = count + 1, last_at = excluded.last_at",
                    args,
                )
            elif name == "search_seen":
                # Sync only says "this term exists in the browser's library". Repeating
                # the same sync must not inflate the count the recommender reads.
                conn.execute(
                    "INSERT INTO search_terms(user_id, term, count, last_at) VALUES (?,?,1,?) "
                    "ON CONFLICT(user_id, term) DO NOTHING",
                    args,
                )
        # Keep per-user search history bounded.
        users = {args[0] for _name, args in ops if _name in ("search", "search_seen")}
        for user_id in users:
            conn.execute(
                "DELETE FROM search_terms WHERE user_id = ? AND term NOT IN "
                "(SELECT term FROM search_terms WHERE user_id = ? ORDER BY last_at DESC LIMIT 300)",
                (user_id, user_id),
            )

    # ------------------------------------------------------------------ library
    async def sync(self, user_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        """Merge a browser's local library into the account (union, never a delete)."""
        now = self._clock()
        events: list[dict[str, Any]] = []
        for like in (snapshot.get("likes") or [])[:2000]:
            if isinstance(like, dict):
                events.append({"type": "like", "track_id": like.get("id"), "at": like.get("at")})
        for item in (snapshot.get("history") or [])[:500]:
            if isinstance(item, dict):
                at = _event_time(item.get("at"), now)
                events.append({
                    "type": "play", "client_id": f"imp-{item.get('id')}-{at}", "track_id": item.get("id"),
                    "at": at, "completed": True, "context": "import",
                    "duration_ms": item.get("duration_ms") or 0, "listened_ms": item.get("listened_ms") or 0,
                })
        for start in range(0, len(events), MAX_BATCH):
            await self.record_events(user_id, events[start : start + MAX_BATCH])
        seen: list[tuple[str, tuple[Any, ...]]] = []
        for term in (snapshot.get("searches") or [])[:100]:
            normal = normalise_term(term)
            if normal is not None:
                seen.append(("search_seen", (user_id, normal, int(now))))
        if seen:
            await self.db.write(lambda c: self._apply(c, seen))
            self._mirrored(("searches", user_id))
        return await self.library(user_id)

    async def library(self, user_id: str, history_limit: int = 200) -> dict[str, Any]:
        def read(conn: sqlite3.Connection) -> dict[str, Any]:
            likes = conn.execute(
                "SELECT track_id, created_at FROM likes WHERE user_id = ? ORDER BY created_at DESC LIMIT 2000", (user_id,)
            ).fetchall()
            history = conn.execute(
                "SELECT track_id, MAX(started_at) AS at, SUM(listened_ms) AS ms FROM plays WHERE user_id = ? "
                "GROUP BY track_id ORDER BY at DESC LIMIT ?",
                (user_id, history_limit),
            ).fetchall()
            terms = conn.execute(
                "SELECT term, count FROM search_terms WHERE user_id = ? ORDER BY last_at DESC LIMIT 30", (user_id,)
            ).fetchall()
            totals = conn.execute(
                "SELECT COUNT(*) AS plays, COALESCE(SUM(listened_ms), 0) AS ms FROM plays WHERE user_id = ?", (user_id,)
            ).fetchone()
            return {
                "likes": [{"id": r["track_id"], "at": r["created_at"]} for r in likes],
                "history": [{"id": r["track_id"], "at": r["at"], "listened_ms": r["ms"]} for r in history],
                "searches": [{"q": r["term"], "count": r["count"]} for r in terms],
                "stats": {
                    "plays": int(totals["plays"]),
                    "listened_minutes": int(totals["ms"] // 60000),
                    "likes": len(likes),
                },
            }

        return await self.db.read(read)

    # ------------------------------------------------------------------ affinity
    async def affinity(self, user_id: str, *, seeds: int = 6, artists: int = 4, genres: int = 3) -> Affinity:
        """Ranked taste signals from recent plays, likes and searches.

        Each play is weighted by how much of the track was heard (a skip counts
        against), decayed with a 14-day half-life so taste follows the listener;
        a like is worth three full listens and decays over 30 days.
        """
        now = self._clock()

        def read(conn: sqlite3.Connection) -> tuple[list[sqlite3.Row], list[sqlite3.Row], list[sqlite3.Row]]:
            plays = conn.execute(
                "SELECT p.track_id, p.started_at, p.listened_ms, p.duration_ms, p.completed, "
                "t.artist_id, t.artist, t.genre FROM plays p LEFT JOIN tracks t ON t.id = p.track_id "
                "WHERE p.user_id = ? ORDER BY p.started_at DESC LIMIT 500",
                (user_id,),
            ).fetchall()
            likes = conn.execute(
                "SELECT l.track_id, l.created_at, t.artist_id, t.artist, t.genre FROM likes l "
                "LEFT JOIN tracks t ON t.id = l.track_id WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 300",
                (user_id,),
            ).fetchall()
            terms = conn.execute(
                "SELECT term, count, last_at FROM search_terms WHERE user_id = ? ORDER BY last_at DESC LIMIT 60",
                (user_id,),
            ).fetchall()
            return plays, likes, terms

        plays, likes, terms = await self.db.read(read)

        track_score: dict[str, float] = {}
        artist_score: dict[str, float] = {}
        artist_name: dict[str, str] = {}
        genre_score: dict[str, float] = {}
        known: set[str] = set()

        def credit(track_id: str, artist_id: str | None, artist: str | None, genre: str | None, score: float) -> None:
            track_score[track_id] = track_score.get(track_id, 0.0) + score
            if artist_id:
                artist_score[artist_id] = artist_score.get(artist_id, 0.0) + score
                artist_name.setdefault(artist_id, artist or "")
            if genre and score > 0:
                genre_score[genre] = genre_score.get(genre, 0.0) + score

        for row in plays:
            known.add(row["track_id"])
            age_days = max(0.0, (now - row["started_at"]) / 86400)
            weight = play_weight(row["listened_ms"], row["duration_ms"], bool(row["completed"]))
            credit(row["track_id"], row["artist_id"], row["artist"], row["genre"], weight * 0.5 ** (age_days / 14))
        for row in likes:
            known.add(row["track_id"])
            age_days = max(0.0, (now - row["created_at"]) / 86400)
            credit(row["track_id"], row["artist_id"], row["artist"], row["genre"], 3.0 * 0.5 ** (age_days / 30))

        term_score = {
            row["term"]: row["count"] * 0.5 ** (max(0.0, (now - row["last_at"]) / 86400) / 21) for row in terms
        }
        positive = lambda scores: sorted(((k, v) for k, v in scores.items() if v > 0), key=lambda kv: kv[1], reverse=True)  # noqa: E731
        return Affinity(
            seed_tracks=[k for k, _ in positive(track_score)[:seeds]],
            artists=[(k, artist_name.get(k, "")) for k, _ in positive(artist_score)[:artists]],
            genres=[k for k, _ in positive(genre_score)[:genres]],
            terms=[k for k, _ in positive(term_score)[:3]],
            known=known,
            skipped_artists={k for k, v in artist_score.items() if v < -0.8},
        )

    # ------------------------------------------------------------------ housekeeping
    async def prune(self) -> dict[str, int]:
        now = int(self._clock())
        cutoff_plays = now - 365 * 86400

        def tx(conn: sqlite3.Connection) -> dict[str, int]:
            tokens = conn.execute("DELETE FROM auth_tokens WHERE expires_at < ?", (now,)).rowcount
            plays = conn.execute("DELETE FROM plays WHERE started_at < ?", (cutoff_plays,)).rowcount
            return {"tokens": tokens, "plays": plays}

        return await self.db.write(tx)
