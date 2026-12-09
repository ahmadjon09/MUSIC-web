"""Operator-only account controls and measured process telemetry."""
from __future__ import annotations

import asyncio
import os
import secrets
import shutil
import time
from pathlib import Path
from typing import Any

from ..core.db import INTEGRITY_ERRORS
from ..core.errors import EmailTaken, InvalidRequest, NotFound
from ..core.logging import metrics
from .accounts import (
    check_password,
    hash_password,
    make_avatar_seed,
    normalise_display_name,
    normalise_email,
)
from .imgbb import is_imgbb_url
from .profile_photo import photo_url


def _admin_avatar(row: Any) -> tuple[str, bool]:
    imgbb = row["photo_imgbb_url"] if "photo_imgbb_url" in row.keys() else None
    digest = row["photo_digest"] if "photo_digest" in row.keys() else None
    if imgbb and is_imgbb_url(imgbb):
        return imgbb, True
    local = photo_url(row["id"], digest, "sm")
    if local:
        return local, True
    return f"/api/v1/avatar/{row['avatar_seed']}.svg", False


def _admin_user_dict(row: Any) -> dict[str, Any]:
    data = dict(row)
    avatar_url, has_photo = _admin_avatar(row)
    data.pop("avatar_seed", None)
    data.pop("photo_digest", None)
    data.pop("photo_imgbb_url", None)
    data["avatar_url"] = avatar_url
    data["has_photo"] = has_photo
    return data


class AdminService:
    def __init__(self, db, accounts=None):
        self.db, self.accounts = db, accounts

    async def users(self, query="", offset=0, limit=30):
        query = query.strip()[:100]
        # Treat SQL pattern characters literally.
        term = "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        def read(c):
            where = "WHERE u.email LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\'"
            count = c.execute(f"SELECT COUNT(*) FROM users u {where}", (term, term)).fetchone()[0]
            rows = c.execute(
                "SELECT u.id,u.email,u.display_name,u.avatar_seed,u.created_at,u.last_login_at,"
                "p.digest AS photo_digest,p.imgbb_url AS photo_imgbb_url,"
                "COALESCE(a.role,'user') role,COALESCE(a.banned,0) banned,COALESCE(a.reason,'') reason,"
                "(SELECT COUNT(*) FROM auth_tokens t WHERE t.user_id=u.id AND t.expires_at>?) sessions "
                f"FROM users u LEFT JOIN profile_photo p ON p.user_id=u.id LEFT JOIN account_access a ON a.user_id=u.id {where} ORDER BY u.created_at DESC,u.id LIMIT ? OFFSET ?",
                (int(time.time()), term, term, limit, offset),
            ).fetchall()
            return {"items": [_admin_user_dict(row) for row in rows], "total": count}
        return await self.db.read(read)

    async def change(self, actor_id, target_id, action, reason=""):
        reason = " ".join(reason.split())[:300]
        now = int(time.time())
        def tx(c):
            # Recheck authority in the write transaction; a concurrent demotion must win.
            actor = c.execute("SELECT role,banned FROM account_access WHERE user_id=?", (actor_id,)).fetchone()
            if not actor or actor["role"] != "admin" or actor["banned"]:
                raise InvalidRequest("Administrator access required.")
            if not c.execute("SELECT 1 FROM users WHERE id=?", (target_id,)).fetchone():
                raise NotFound("Account not found.")
            if actor_id == target_id:
                raise InvalidRequest("You cannot change your own access here.")
            current = c.execute("SELECT role,banned FROM account_access WHERE user_id=?", (target_id,)).fetchone()
            role = current["role"] if current else "user"
            banned = current["banned"] if current else 0
            access_reason = reason
            if action == "ban":
                if not access_reason:
                    raise InvalidRequest("Enter a reason for the suspension.")
                banned = 1
            elif action == "unban":
                banned, access_reason = 0, ""
            elif action == "promote":
                if banned:
                    raise InvalidRequest("Restore the account before granting access.")
                role = "admin"
            elif action == "demote":
                role = "user"
            elif action != "revoke-sessions":
                raise InvalidRequest("Unknown account action.")
            c.execute(
                "INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (?,?,?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,banned=excluded.banned,reason=excluded.reason,updated_at=excluded.updated_at",
                (target_id, role, banned, access_reason, now),
            )
            if action in ("ban", "demote", "revoke-sessions"):
                c.execute("DELETE FROM auth_tokens WHERE user_id=?", (target_id,))
            c.execute("INSERT INTO admin_audit(actor_id,target_id,action,reason,at) VALUES (?,?,?,?,?)", (actor_id, target_id, action, access_reason, now))
        await self.db.write(tx)
        if self.accounts:
            self.accounts._memo.clear()
        return {"ok": True}

    async def ensure_initial_admin(self, email: str = "", password: str = ""):
        """Create or promote an initial administrator automatically when none exists."""
        has_admin = await self.db.read(
            lambda c: c.execute(
                "SELECT 1 FROM account_access WHERE role='admin' AND banned=0 LIMIT 1"
            ).fetchone()
            is not None
        )
        if has_admin:
            return None

        target_email = normalise_email(email or "admin@auralis.vebox.uz")
        plain_password = password.strip() if password else ""
        generated = False
        if plain_password:
            check_password(plain_password, target_email)
        else:
            plain_password = secrets.token_urlsafe(14)
            generated = True

        password_hash = await asyncio.to_thread(hash_password, plain_password)
        now = int(time.time())
        new_user_id = secrets.token_hex(8)
        avatar_seed = make_avatar_seed(new_user_id, target_email)

        def tx(c):
            if c.execute(
                "SELECT 1 FROM account_access WHERE role='admin' AND banned=0 LIMIT 1"
            ).fetchone():
                return None
            existing = c.execute(
                "SELECT id FROM users WHERE email=?", (target_email,)
            ).fetchone()
            if existing:
                uid = existing["id"]
                created = False
                if password:
                    c.execute(
                        "UPDATE users SET password_hash=? WHERE id=?",
                        (password_hash, uid),
                    )
            else:
                uid = new_user_id
                created = True
                c.execute(
                    "INSERT INTO users(id, email, display_name, password_hash, avatar_seed, created_at, last_login_at) "
                    "VALUES (?,?,?,?,?,?,?)",
                    (uid, target_email, "Administrator", password_hash, avatar_seed, now, now),
                )
                c.execute(
                    "INSERT INTO account_consent(user_id, version, accepted_at) VALUES (?,?,?) "
                    "ON CONFLICT(user_id) DO NOTHING",
                    (uid, "2026-11", now),
                )
            c.execute(
                "INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (?,'admin',0,'',?) "
                "ON CONFLICT(user_id) DO UPDATE SET role='admin',banned=0,reason='',updated_at=excluded.updated_at",
                (uid, now),
            )
            c.execute(
                "INSERT INTO admin_audit(actor_id,target_id,action,reason,at) VALUES ('auto',?,'promote','Auto-generated initial administrator',?)",
                (uid, now),
            )
            return {
                "user_id": uid,
                "email": target_email,
                "password": plain_password if (created or bool(password)) else None,
                "created": created,
                "generated": generated and created,
            }

        result = await self.db.write(tx)
        if result and self.accounts:
            self.accounts._memo.clear()
        return result

    async def update_user(
        self,
        actor_id: str,
        target_id: str,
        *,
        email: str | None = None,
        display_name: str | None = None,
        password: str | None = None,
        role: str | None = None,
        banned: bool | None = None,
        reason: str = "",
    ):
        """Full account edit for administrators, including email, display name, password, role, and status."""
        if email is None and display_name is None and password is None and role is None and banned is None:
            raise InvalidRequest("Provide at least one account field to update.")
        if role is not None and role not in ("user", "admin"):
            raise InvalidRequest("Choose a valid role.")

        clean_email = normalise_email(email) if email is not None else None
        clean_name = normalise_display_name(display_name) if display_name is not None else None
        clean_reason = " ".join(reason.split())[:300]

        current_row = await self.db.read(
            lambda c: c.execute("SELECT email FROM users WHERE id=?", (target_id,)).fetchone()
        )
        if not current_row:
            raise NotFound("Account not found.")
        old_email = current_row["email"]
        effective_email = clean_email or old_email

        hashed_password: str | None = None
        if password is not None:
            check_password(password, effective_email)
            hashed_password = await asyncio.to_thread(hash_password, password)

        now = int(time.time())

        def tx(c):
            actor = c.execute(
                "SELECT role,banned FROM account_access WHERE user_id=?", (actor_id,)
            ).fetchone()
            if not actor or actor["role"] != "admin" or actor["banned"]:
                raise InvalidRequest("Administrator access required.")
            target = c.execute(
                "SELECT u.id,u.email,u.display_name,COALESCE(a.role,'user') role,COALESCE(a.banned,0) banned,COALESCE(a.reason,'') reason "
                "FROM users u LEFT JOIN account_access a ON a.user_id=u.id WHERE u.id=?",
                (target_id,),
            ).fetchone()
            if not target:
                raise NotFound("Account not found.")

            next_role = role if role is not None else target["role"]
            next_banned = int(banned) if banned is not None else int(target["banned"])
            if actor_id == target_id:
                if next_banned:
                    raise InvalidRequest("You cannot suspend your own account.")
                if next_role != "admin":
                    raise InvalidRequest("You cannot remove your own admin access.")

            next_reason = clean_reason if next_banned else ""
            if next_banned and not next_reason:
                next_reason = target["reason"] or "Suspended by administrator"
            if next_banned and next_role == "admin":
                pass  # keep role untouched unless changed explicitly

            user_updates: list[str] = []
            user_params: list[object] = []
            changes: list[str] = []
            if clean_email is not None and clean_email != target["email"]:
                user_updates.append("email=?")
                user_params.append(clean_email)
                changes.append("email")
            if clean_name is not None and clean_name != target["display_name"]:
                user_updates.append("display_name=?")
                user_params.append(clean_name)
                changes.append("display_name")
            if hashed_password is not None:
                user_updates.append("password_hash=?")
                user_params.append(hashed_password)
                changes.append("password")

            if user_updates:
                user_params.append(target_id)
                try:
                    c.execute(
                        f"UPDATE users SET {', '.join(user_updates)} WHERE id=?",
                        tuple(user_params),
                    )
                except INTEGRITY_ERRORS as exc:
                    raise EmailTaken("An account with this email already exists.") from exc

            access_changed = next_role != target["role"] or next_banned != int(target["banned"]) or (
                next_banned and next_reason != target["reason"]
            )
            if access_changed or role is not None or banned is not None:
                c.execute(
                    "INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (?,?,?,?,?) "
                    "ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,banned=excluded.banned,reason=excluded.reason,updated_at=excluded.updated_at",
                    (target_id, next_role, next_banned, next_reason, now),
                )
                if next_role != target["role"]:
                    changes.append(f"role={next_role}")
                if next_banned != int(target["banned"]):
                    changes.append("banned" if next_banned else "unbanned")

            revoke_sessions = (
                next_banned
                or next_role != "admin" and target["role"] == "admin"
                or (actor_id != target_id and (hashed_password is not None or clean_email is not None))
            )
            if revoke_sessions:
                c.execute("DELETE FROM auth_tokens WHERE user_id=?", (target_id,))

            summary = f"Updated {', '.join(changes)}" if changes else "Updated account"
            if clean_reason and not next_banned:
                summary = f"{summary}: {clean_reason}"[:300]
            c.execute(
                "INSERT INTO admin_audit(actor_id,target_id,action,reason,at) VALUES (?,?,?,?,?)",
                (actor_id, target_id, "edit", summary[:300], now),
            )

            updated = c.execute(
                "SELECT u.id,u.email,u.display_name,u.avatar_seed,u.created_at,u.last_login_at,"
                "p.digest AS photo_digest,p.imgbb_url AS photo_imgbb_url,"
                "COALESCE(a.role,'user') role,COALESCE(a.banned,0) banned,COALESCE(a.reason,'') reason,"
                "(SELECT COUNT(*) FROM auth_tokens t WHERE t.user_id=u.id AND t.expires_at>?) sessions "
                "FROM users u LEFT JOIN profile_photo p ON p.user_id=u.id LEFT JOIN account_access a ON a.user_id=u.id WHERE u.id=?",
                (now, target_id),
            ).fetchone()
            return _admin_user_dict(updated)

        updated_user = await self.db.write(tx)
        if self.accounts:
            self.accounts._memo.clear()
            self.accounts._failures.pop(old_email, None)
            self.accounts._failures.pop(effective_email, None)
        return {"ok": True, "user": updated_user}

    async def bootstrap(self, email):
        """Grant the one-time initial admin role to the configured account."""
        now = int(time.time())

        def tx(c):
            used = c.execute(
                "SELECT 1 FROM admin_audit WHERE actor_id='bootstrap' AND action='promote' LIMIT 1"
            ).fetchone()
            admins = c.execute(
                "SELECT 1 FROM account_access WHERE role='admin' AND banned=0 LIMIT 1"
            ).fetchone()
            if used or admins:
                raise InvalidRequest("Initial administrator setup is already closed.")
            user = c.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
            if not user:
                raise NotFound("Register the configured account before setup.")
            current = c.execute(
                "SELECT banned FROM account_access WHERE user_id=?", (user["id"],)
            ).fetchone()
            if current and current["banned"]:
                raise InvalidRequest("This account cannot be granted administrator access.")
            c.execute(
                "INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (?,'admin',0,'',?) "
                "ON CONFLICT(user_id) DO UPDATE SET role='admin',banned=0,reason='',updated_at=excluded.updated_at",
                (user["id"], now),
            )
            c.execute(
                "INSERT INTO admin_audit(actor_id,target_id,action,reason,at) VALUES ('bootstrap',?,'promote','Initial administrator setup',?)",
                (user["id"], now),
            )
            return user["id"]

        await self.db.write(tx)
        if self.accounts:
            self.accounts._memo.clear()
        return {"ok": True}

    async def audit(self):
        return await self.db.read(lambda c: [dict(row) for row in c.execute(
            "SELECT a.id,a.action,a.reason,a.at,a.actor_id,a.target_id,"
            "u.display_name actor_name,t.display_name target_name FROM admin_audit a "
            "LEFT JOIN users u ON u.id=a.actor_id LEFT JOIN users t ON t.id=a.target_id ORDER BY a.id DESC LIMIT 100"
        )])


class Sampler:
    def __init__(self, services):
        self.services = services
        self.previous = None

    async def sample(self):
        stamp, wall, cpu = int(time.time()), time.monotonic(), time.process_time()
        snapshot = metrics.snapshot()
        requests = snapshot["counters"].get("http_requests", 0)
        errors = snapshot["counters"].get("http_errors", 0)
        timings = snapshot["timings"].get("http_all", {})
        cpu_percent = request_rate = error_rate = None
        if self.previous:
            prev_wall, prev_cpu, prev_requests, prev_errors = self.previous
            delta = max(0.001, wall - prev_wall)
            cpu_percent = round(max(0, (cpu - prev_cpu) / delta * 100), 2)
            request_rate = round(max(0, requests - prev_requests) / delta, 3)
            error_rate = round(max(0, errors - prev_errors) / delta, 3)
        self.previous = wall, cpu, requests, errors
        rss = None
        try:
            for line in Path('/proc/self/status').read_text().splitlines():
                if line.startswith('VmRSS:'):
                    rss = round(int(line.split()[1]) / 1024, 2)
        except OSError:
            pass
        root = Path(self.services.settings.database_path).parent
        while not root.exists() and root != root.parent:
            root = root.parent
        disk = shutil.disk_usage(root)
        values = (stamp, cpu_percent, rss, round(disk.used / disk.total * 100, 2), request_rate, error_rate, timings.get("avg_ms"))
        def tx(c):
            c.execute(
                "INSERT INTO admin_sample(at,cpu_percent,rss_mb,disk_used_percent,requests_per_second,errors_per_second,latency_ms) "
                "VALUES (?,?,?,?,?,?,?) "
                "ON CONFLICT(at) DO UPDATE SET cpu_percent=excluded.cpu_percent, rss_mb=excluded.rss_mb, "
                "disk_used_percent=excluded.disk_used_percent, requests_per_second=excluded.requests_per_second, "
                "errors_per_second=excluded.errors_per_second, latency_ms=excluded.latency_ms",
                values,
            )
            c.execute("DELETE FROM admin_sample WHERE at<?", (stamp - 86400,))
        await self.services.db.write(tx)

    async def run(self):
        while True:
            try:
                await self.sample()
            except asyncio.CancelledError:
                raise
            except Exception:
                # Telemetry must never stop playback or expose exception details.
                pass
            await asyncio.sleep(5)


async def dashboard(services):
    now = int(time.time())
    def read(c):
        return {
            "users": c.execute("SELECT COUNT(*) FROM users").fetchone()[0],
            "banned": c.execute("SELECT COUNT(*) FROM account_access WHERE banned=1").fetchone()[0],
            "sessions": c.execute("SELECT COUNT(*) FROM auth_tokens WHERE expires_at>?", (now,)).fetchone()[0],
            "plays": c.execute("SELECT COUNT(*) FROM plays").fetchone()[0],
            "feeds": c.execute("SELECT COUNT(*) FROM recommendation_feed").fetchone()[0],
            "samples": [dict(row) for row in c.execute("SELECT * FROM (SELECT * FROM admin_sample ORDER BY at DESC LIMIT 720) ORDER BY at")],
            "restarts": [row[0] for row in c.execute("SELECT started_at FROM server_restart ORDER BY started_at DESC LIMIT 30")],
        }
    result = await services.db.read(read)
    result.update(generated_at=now, uptime_seconds=max(0, int(time.time() - services.started_at)), cpu_cores=os.cpu_count())
    streamer_health = await services.streamer.health_payload() if services.streamer else None
    if streamer_health:
        cache = streamer_health.get("cache") if isinstance(streamer_health.get("cache"), dict) else {}
        result["streamer"] = {
            "state": "ok",
            "uptime_seconds": int(streamer_health.get("uptime_seconds") or 0),
            "stream_requests": int(streamer_health.get("stream_requests") or 0),
            "cache_hits": int(streamer_health.get("cache_hits") or 0),
            "cache_misses": int(streamer_health.get("cache_misses") or 0),
            "cached_tracks": int(cache.get("tracks") or 0),
            "cached_bytes": int(cache.get("bytes") or 0),
            "cache_max_bytes": int(cache.get("max_bytes") or 0),
        }
    else:
        result["streamer"] = {"state": "down", "uptime_seconds": 0, "stream_requests": 0,
                              "cache_hits": 0, "cache_misses": 0, "cached_tracks": 0,
                              "cached_bytes": 0, "cache_max_bytes": 0}
    if services.status:
        status = await services.status.snapshot()
        result["components"] = [{key: component.get(key) for key in ("id", "name", "state", "uptime_90d", "latency_24h", "latency_p50_ms", "latency_p95_ms")} for component in status["components"]]
        result["incidents"] = status["incidents"][:20]
    else:
        result["components"], result["incidents"] = [], []
    return result
