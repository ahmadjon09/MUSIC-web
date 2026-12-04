"""Operator-only account controls and measured process telemetry."""
from __future__ import annotations

import asyncio
import os
import shutil
import time
from pathlib import Path

from ..core.errors import InvalidRequest, NotFound
from ..core.logging import metrics

#: The account search filter, shared by the count and the page so the two can
#: never disagree about which rows they are talking about.
USER_SEARCH_WHERE = (
    "WHERE u.email LIKE %s ESCAPE '\\' OR u.display_name LIKE %s ESCAPE '\\'"
)


class AdminService:
    def __init__(self, db, accounts=None):
        self.db, self.accounts = db, accounts

    async def users(self, query="", offset=0, limit=30):
        query = query.strip()[:100]
        # Treat SQL pattern characters literally.
        term = "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        def read(c):
            count = c.execute(
                f"SELECT COUNT(*) FROM users u {USER_SEARCH_WHERE}", (term, term)
            ).fetchone()[0]
            rows = c.execute(
                "SELECT u.id,u.email,u.display_name,u.created_at,u.last_login_at,COALESCE(a.role,'user') role,"
                "COALESCE(a.banned,0) banned,COALESCE(a.reason,'') reason,"
                "(SELECT COUNT(*) FROM auth_tokens t WHERE t.user_id=u.id AND t.expires_at>%s) sessions "
                f"FROM users u LEFT JOIN account_access a ON a.user_id=u.id {USER_SEARCH_WHERE} "
                "ORDER BY u.created_at DESC,u.id LIMIT %s OFFSET %s",
                (int(time.time()), term, term, limit, offset),
            ).fetchall()
            return {"items": [dict(row) for row in rows], "total": count}
        return await self.db.read(read)

    async def change(self, actor_id, target_id, action, reason=""):
        reason = " ".join(reason.split())[:300]
        now = int(time.time())
        def tx(c):
            # Recheck authority in the write transaction; a concurrent demotion must win.
            actor = c.execute("SELECT role,banned FROM account_access WHERE user_id=%s", (actor_id,)).fetchone()
            if not actor or actor["role"] != "admin" or actor["banned"]:
                raise InvalidRequest("Administrator access required.")
            if not c.execute("SELECT 1 FROM users WHERE id=%s", (target_id,)).fetchone():
                raise NotFound("Account not found.")
            if actor_id == target_id:
                raise InvalidRequest("You cannot change your own access here.")
            current = c.execute("SELECT role,banned FROM account_access WHERE user_id=%s", (target_id,)).fetchone()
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
                "INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (%s,%s,%s,%s,%s) "
                "ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,banned=excluded.banned,reason=excluded.reason,updated_at=excluded.updated_at",
                (target_id, role, banned, access_reason, now),
            )
            if action in ("ban", "demote", "revoke-sessions"):
                c.execute("DELETE FROM auth_tokens WHERE user_id=%s", (target_id,))
            c.execute("INSERT INTO admin_audit(actor_id,target_id,action,reason,at) VALUES (%s,%s,%s,%s,%s)", (actor_id, target_id, action, access_reason, now))
        await self.db.write(tx)
        if self.accounts:
            self.accounts._memo.clear()
        return {"ok": True}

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
            user = c.execute("SELECT id FROM users WHERE email=%s", (email,)).fetchone()
            if not user:
                raise NotFound("Register the configured account before setup.")
            current = c.execute(
                "SELECT banned FROM account_access WHERE user_id=%s", (user["id"],)
            ).fetchone()
            if current and current["banned"]:
                raise InvalidRequest("This account cannot be granted administrator access.")
            c.execute(
                "INSERT INTO account_access(user_id,role,banned,reason,updated_at) VALUES (%s,'admin',0,'',%s) "
                "ON CONFLICT(user_id) DO UPDATE SET role='admin',banned=0,reason='',updated_at=excluded.updated_at",
                (user["id"], now),
            )
            c.execute(
                "INSERT INTO admin_audit(actor_id,target_id,action,reason,at) VALUES ('bootstrap',%s,'promote','Initial administrator setup',%s)",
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
        # The database is a PostgreSQL server, not a file in this process, so the
        # disk we report is the one holding the local working set: the data
        # directory when there is one, otherwise the process' working directory.
        root = Path(self.services.settings.data_dir or Path.cwd())
        while not root.exists() and root != root.parent:
            root = root.parent
        disk = shutil.disk_usage(root)
        values = (stamp, cpu_percent, rss, round(disk.used / disk.total * 100, 2), request_rate, error_rate, timings.get("avg_ms"))
        def tx(c):
            c.execute(
                "INSERT INTO admin_sample(at, cpu_percent, rss_mb, disk_used_percent, "
                "requests_per_second, errors_per_second, latency_ms) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s) "
                "ON CONFLICT (at) DO UPDATE SET cpu_percent = excluded.cpu_percent, "
                "rss_mb = excluded.rss_mb, disk_used_percent = excluded.disk_used_percent, "
                "requests_per_second = excluded.requests_per_second, "
                "errors_per_second = excluded.errors_per_second, latency_ms = excluded.latency_ms",
                values,
            )
            c.execute("DELETE FROM admin_sample WHERE at<%s", (stamp - 86400,))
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
            "sessions": c.execute("SELECT COUNT(*) FROM auth_tokens WHERE expires_at>%s", (now,)).fetchone()[0],
            "plays": c.execute("SELECT COUNT(*) FROM plays").fetchone()[0],
            "feeds": c.execute("SELECT COUNT(*) FROM recommendation_feed").fetchone()[0],
            "samples": [dict(row) for row in c.execute("SELECT * FROM (SELECT * FROM admin_sample ORDER BY at DESC LIMIT 720) ORDER BY at")],
            "restarts": [row[0] for row in c.execute("SELECT started_at FROM server_restart ORDER BY started_at DESC LIMIT 30")],
        }
    result = await services.db.read(read)
    result.update(generated_at=now, uptime_seconds=max(0, int(time.time() - services.started_at)), cpu_cores=os.cpu_count())
    if services.status:
        status = await services.status.snapshot()
        result["components"] = [{key: component.get(key) for key in ("id", "name", "state", "uptime_90d", "latency_24h", "latency_p50_ms", "latency_p95_ms")} for component in status["components"]]
        result["incidents"] = status["incidents"][:20]
    else:
        result["components"], result["incidents"] = [], []
    return result
