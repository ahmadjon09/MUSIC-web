"""Social graph: follow users/artists, basic user discovery, and direct messaging."""

from __future__ import annotations

import logging
import os
import secrets
import time
from dataclasses import dataclass
from typing import Any

from ..core.config import Settings, get_settings
from ..core.db import Database
from .imgbb import is_imgbb_url

log = logging.getLogger("auralis.social")


def _now() -> int:
    return int(time.time())


def _new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


@dataclass
class FollowCounts:
    followers: int = 0
    following: int = 0


class SocialService:
    def __init__(self, db: Database, settings: Settings | None = None) -> None:
        self.db = db
        self.settings = settings or get_settings()

    # ------------------------------------------------------------------ follows
    async def follow(self, follower_id: str, target_type: str, target_id: str) -> dict[str, Any]:
        if target_type not in {"user", "artist"}:
            raise ValueError("invalid target_type")
        target_id = str(target_id).strip()
        if not target_id:
            raise ValueError("missing target_id")
        if target_type == "user" and target_id == follower_id:
            raise ValueError("cannot follow yourself")
        now = _now()

        def tx(conn):
            if target_type == "user":
                exists = conn.execute("SELECT 1 FROM users WHERE id=?", (target_id,)).fetchone()
                if not exists:
                    return False
            conn.execute(
                "INSERT INTO user_follow(follower_id, target_type, target_id, created_at) VALUES (?,?,?,?) "
                "ON CONFLICT(follower_id, target_type, target_id) DO NOTHING",
                (follower_id, target_type, target_id, now),
            )
            return True

        ok = await self.db.write(tx)
        if not ok:
            raise ValueError("user not found")
        return {"following": True, **(await self.counts(target_type, target_id))}

    async def unfollow(self, follower_id: str, target_type: str, target_id: str) -> dict[str, Any]:
        await self.db.write(
            lambda conn: conn.execute(
                "DELETE FROM user_follow WHERE follower_id=? AND target_type=? AND target_id=?",
                (follower_id, target_type, str(target_id).strip()),
            )
        )
        return {"following": False, **(await self.counts(target_type, target_id))}

    async def is_following(self, follower_id: str, target_type: str, target_id: str) -> bool:
        row = await self.db.read(
            lambda conn: conn.execute(
                "SELECT 1 FROM user_follow WHERE follower_id=? AND target_type=? AND target_id=?",
                (follower_id, target_type, str(target_id).strip()),
            ).fetchone()
        )
        return bool(row)

    async def counts(self, target_type: str, target_id: str) -> dict[str, int]:
        target_id = str(target_id).strip()
        if target_type == "user":
            row = await self.db.read(
                lambda conn: conn.execute(
                    """
                    SELECT
                      (SELECT COUNT(*) FROM user_follow WHERE target_type='user' AND target_id=?) AS followers,
                      (SELECT COUNT(*) FROM user_follow WHERE follower_id=? AND target_type='user') AS following
                    """,
                    (target_id, target_id),
                ).fetchone()
            )
            return {"followers": int(row["followers"] or 0), "following": int(row["following"] or 0)}
        row = await self.db.read(
            lambda conn: conn.execute(
                "SELECT COUNT(*) AS followers FROM user_follow WHERE target_type='artist' AND target_id=?",
                (target_id,),
            ).fetchone()
        )
        return {"followers": int(row["followers"] or 0), "following": 0}

    async def list_followers(self, user_id: str, limit: int = 50) -> list[dict[str, Any]]:
        rows = await self.db.read(
            lambda conn: conn.execute(
                """
                SELECT u.id, u.display_name, u.avatar_seed, p.digest AS photo_digest, p.imgbb_url AS photo_imgbb_url, f.created_at
                FROM user_follow f
                JOIN users u ON u.id = f.follower_id
                LEFT JOIN profile_photo p ON p.user_id = u.id
                WHERE f.target_type='user' AND f.target_id=?
                ORDER BY f.created_at DESC LIMIT ?
                """,
                (user_id, max(1, min(limit, 100))),
            ).fetchall()
        )
        return [self._user_row(r) for r in rows]

    async def list_following(self, user_id: str, limit: int = 50) -> list[dict[str, Any]]:
        rows = await self.db.read(
            lambda conn: conn.execute(
                """
                SELECT f.target_type, f.target_id, f.created_at,
                       u.display_name, u.avatar_seed, p.digest AS photo_digest, p.imgbb_url AS photo_imgbb_url
                FROM user_follow f
                LEFT JOIN users u ON f.target_type='user' AND u.id = f.target_id
                LEFT JOIN profile_photo p ON f.target_type='user' AND p.user_id = u.id
                WHERE f.follower_id=?
                ORDER BY f.created_at DESC LIMIT ?
                """,
                (user_id, max(1, min(limit, 100))),
            ).fetchall()
        )
        out: list[dict[str, Any]] = []
        for r in rows:
            if r["target_type"] == "user":
                imgbb = r["photo_imgbb_url"] if is_imgbb_url(r["photo_imgbb_url"]) else None
                avatar = imgbb or (f"/api/v1/avatar/{r['avatar_seed']}.svg" if r["avatar_seed"] else None)
                out.append({
                    "type": "user",
                    "id": r["target_id"],
                    "display_name": r["display_name"],
                    "avatar_url": avatar,
                    "has_photo": bool(r["photo_digest"] or imgbb),
                    "created_at": int(r["created_at"]),
                })
            else:
                out.append({
                    "type": "artist",
                    "id": r["target_id"],
                    "created_at": int(r["created_at"]),
                })
        return out

    async def search_users(self, query: str, *, viewer_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        q = (query or "").strip().lower()
        if len(q) < 2:
            return []
        like = f"%{q}%"
        rows = await self.db.read(
            lambda conn: conn.execute(
                """
                SELECT u.id, u.display_name, u.avatar_seed, p.digest AS photo_digest, p.imgbb_url AS photo_imgbb_url,
                       EXISTS(SELECT 1 FROM user_follow f WHERE f.follower_id=? AND f.target_type='user' AND f.target_id=u.id) AS is_following
                FROM users u
                LEFT JOIN profile_photo p ON p.user_id = u.id
                WHERE LOWER(u.display_name) LIKE ? OR LOWER(u.email) LIKE ?
                ORDER BY u.display_name LIMIT ?
                """,
                (viewer_id or "", like, like, max(1, min(limit, 50))),
            ).fetchall()
        )
        out = []
        for r in rows:
            imgbb = r["photo_imgbb_url"] if is_imgbb_url(r["photo_imgbb_url"]) else None
            out.append({
                "id": r["id"],
                "display_name": r["display_name"],
                "avatar_url": imgbb or f"/api/v1/avatar/{r['avatar_seed']}.svg",
                "has_photo": bool(r["photo_digest"] or imgbb),
                "is_following": bool(r["is_following"]),
            })
        return out

    @staticmethod
    def _user_row(r) -> dict[str, Any]:
        imgbb = r["photo_imgbb_url"] if is_imgbb_url(r["photo_imgbb_url"]) else None
        return {
            "id": r["id"],
            "display_name": r["display_name"],
            "avatar_url": imgbb or f"/api/v1/avatar/{r['avatar_seed']}.svg",
            "has_photo": bool(r["photo_digest"] or imgbb),
            "created_at": int(r["created_at"]),
        }
