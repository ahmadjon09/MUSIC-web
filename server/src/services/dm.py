"""Direct messaging: conversations, messages, track shares, and 2-day media."""

from __future__ import annotations

import logging
import os
import secrets
import time
from pathlib import Path
from typing import Any

from ..core.config import Settings, get_settings
from ..core.db import Database
from .imgbb import ImgBBService, is_imgbb_url

log = logging.getLogger("auralis.dm")

MEDIA_TTL_SECONDS = 2 * 24 * 3600
MAX_TEXT = 2000
MAX_MEDIA_BYTES = 12 * 1024 * 1024


def _now() -> int:
    return int(time.time())


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


class DMService:
    def __init__(self, db: Database, settings: Settings | None = None, *, imgbb: ImgBBService | None = None) -> None:
        self.db = db
        self.settings = settings or get_settings()
        self.imgbb = imgbb
        self.media_root = Path(self.settings.data_dir or os.path.expanduser("~/.local/share/auralis")) / "dm_media"

    # ------------------------------------------------------------------ conversations
    async def get_or_create_direct(self, user_a: str, user_b: str) -> dict[str, Any]:
        if user_a == user_b:
            raise ValueError("cannot message yourself")
        users = sorted([user_a, user_b])

        def tx(conn):
            row = conn.execute(
                """
                SELECT c.id, c.created_at, c.updated_at
                FROM dm_conversation c
                JOIN dm_participant p1 ON p1.conversation_id=c.id AND p1.user_id=?
                JOIN dm_participant p2 ON p2.conversation_id=c.id AND p2.user_id=?
                WHERE c.kind='direct'
                LIMIT 1
                """,
                (users[0], users[1]),
            ).fetchone()
            if row:
                return dict(row)
            now = _now()
            cid = _id("dm")
            conn.execute(
                "INSERT INTO dm_conversation(id,kind,created_at,updated_at) VALUES (?,?,?,?)",
                (cid, "direct", now, now),
            )
            for uid in users:
                conn.execute(
                    "INSERT INTO dm_participant(conversation_id,user_id,joined_at,last_read_at) VALUES (?,?,?,?)",
                    (cid, uid, now, 0),
                )
            return {"id": cid, "created_at": now, "updated_at": now}

        conv = await self.db.write(tx)
        return await self.get_conversation(conv["id"], user_a)

    async def list_conversations(self, user_id: str, limit: int = 30) -> list[dict[str, Any]]:
        rows = await self.db.read(
            lambda conn: conn.execute(
                """
                SELECT c.id, c.updated_at, p.last_read_at,
                       u.id AS other_id, u.display_name, u.avatar_seed, ph.digest AS photo_digest, ph.imgbb_url AS photo_imgbb_url,
                       (SELECT body FROM dm_message m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_body,
                       (SELECT kind FROM dm_message m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_kind,
                       (SELECT created_at FROM dm_message m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_at,
                       (SELECT COUNT(*) FROM dm_message m WHERE m.conversation_id=c.id AND m.created_at > p.last_read_at AND m.sender_id != ?) AS unread
                FROM dm_participant p
                JOIN dm_conversation c ON c.id=p.conversation_id
                JOIN dm_participant p2 ON p2.conversation_id=c.id AND p2.user_id != p.user_id
                JOIN users u ON u.id=p2.user_id
                LEFT JOIN profile_photo ph ON ph.user_id=u.id
                WHERE p.user_id=?
                ORDER BY c.updated_at DESC LIMIT ?
                """,
                (user_id, user_id, max(1, min(limit, 100))),
            ).fetchall()
        )
        out = []
        for r in rows:
            imgbb = r["photo_imgbb_url"] if is_imgbb_url(r["photo_imgbb_url"]) else None
            out.append({
                "id": r["id"],
                "updated_at": int(r["updated_at"]),
                "unread": int(r["unread"] or 0),
                "last_message": {
                    "body": r["last_body"] or "",
                    "kind": r["last_kind"] or "text",
                    "created_at": int(r["last_at"] or r["updated_at"]),
                },
                "other_user": {
                    "id": r["other_id"],
                    "display_name": r["display_name"],
                    "avatar_url": imgbb or f"/api/v1/avatar/{r['avatar_seed']}.svg",
                    "has_photo": bool(r["photo_digest"] or imgbb),
                },
            })
        return out

    async def get_conversation(self, conversation_id: str, user_id: str) -> dict[str, Any]:
        row = await self.db.read(
            lambda conn: conn.execute(
                """
                SELECT c.id, c.kind, c.created_at, c.updated_at,
                       u.id AS other_id, u.display_name, u.avatar_seed, ph.digest AS photo_digest, ph.imgbb_url AS photo_imgbb_url
                FROM dm_conversation c
                JOIN dm_participant me ON me.conversation_id=c.id AND me.user_id=?
                JOIN dm_participant p2 ON p2.conversation_id=c.id AND p2.user_id != ?
                JOIN users u ON u.id=p2.user_id
                LEFT JOIN profile_photo ph ON ph.user_id=u.id
                WHERE c.id=?
                """,
                (user_id, user_id, conversation_id),
            ).fetchone()
        )
        if not row:
            raise ValueError("conversation not found")
        imgbb = row["photo_imgbb_url"] if is_imgbb_url(row["photo_imgbb_url"]) else None
        return {
            "id": row["id"],
            "kind": row["kind"],
            "created_at": int(row["created_at"]),
            "updated_at": int(row["updated_at"]),
            "other_user": {
                "id": row["other_id"],
                "display_name": row["display_name"],
                "avatar_url": imgbb or f"/api/v1/avatar/{row['avatar_seed']}.svg",
                "has_photo": bool(row["photo_digest"] or imgbb),
            },
        }

    async def list_messages(self, conversation_id: str, user_id: str, limit: int = 50, before: int | None = None) -> list[dict[str, Any]]:
        await self._assert_member(conversation_id, user_id)
        params: list[Any] = [conversation_id]
        where = "WHERE conversation_id=?"
        if before:
            where += " AND created_at < ?"
            params.append(int(before))
        params.append(max(1, min(limit, 100)))
        rows = await self.db.read(
            lambda conn: conn.execute(
                f"""
                SELECT id, sender_id, kind, body, track_id, media_path, media_url, media_mime, media_size, expires_at, created_at
                FROM dm_message {where}
                ORDER BY created_at DESC LIMIT ?
                """,
                tuple(params),
            ).fetchall()
        )
        now = _now()
        out = []
        for r in reversed(rows):
            expires = r["expires_at"]
            expired = bool(expires and int(expires) <= now)
            remote_url = r["media_url"] if is_imgbb_url(r["media_url"]) else None
            resolved_url = None
            if not expired:
                if remote_url:
                    resolved_url = remote_url
                elif r["media_path"]:
                    resolved_url = f"/api/v1/dm/media/{r['id']}"
            out.append({
                "id": r["id"],
                "sender_id": r["sender_id"],
                "kind": r["kind"],
                "body": "" if expired else (r["body"] or ""),
                "track_id": r["track_id"],
                "media_url": resolved_url,
                "media_mime": r["media_mime"],
                "media_size": r["media_size"],
                "expires_at": int(expires) if expires else None,
                "expired": expired,
                "created_at": int(r["created_at"]),
            })
        await self.mark_read(conversation_id, user_id)
        return out

    async def send_text(self, conversation_id: str, sender_id: str, body: str) -> dict[str, Any]:
        body = (body or "").strip()
        if not body:
            raise ValueError("empty message")
        if len(body) > MAX_TEXT:
            raise ValueError("message too long")
        return await self._insert_message(conversation_id, sender_id, "text", body=body)

    async def send_track(self, conversation_id: str, sender_id: str, track_id: str, body: str = "") -> dict[str, Any]:
        track_id = str(track_id).strip()
        if not track_id:
            raise ValueError("missing track_id")
        return await self._insert_message(conversation_id, sender_id, "track", body=(body or "").strip()[:MAX_TEXT], track_id=track_id)

    async def send_media(self, conversation_id: str, sender_id: str, *, kind: str, data: bytes, mime: str, filename: str) -> dict[str, Any]:
        if kind not in {"image", "audio"}:
            raise ValueError("invalid media kind")
        if not data or len(data) > MAX_MEDIA_BYTES:
            raise ValueError("invalid media size")
        await self._assert_member(conversation_id, sender_id)
        now = _now()
        msg_id = _id("msg")
        expires = now + MEDIA_TTL_SECONDS
        remote_url: str | None = None
        rel: str | None = None
        if kind == "image":
            if self.imgbb is not None and self.imgbb.enabled:
                uploaded = await self.imgbb.upload(data, name=f"dm-{msg_id}", expiration=MEDIA_TTL_SECONDS)
                if uploaded is None:
                    raise ValueError("could not upload image to image host")
                remote_url = uploaded.url
            elif self.settings.environment != "test":
                raise ValueError("image hosting (IMGBB_API_KEY) is not configured")
        if not remote_url:
            safe = "".join(ch for ch in (filename or "file") if ch.isalnum() or ch in "._-")[:80] or "file"
            folder = self.media_root / conversation_id
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / f"{msg_id}_{safe}"
            path.write_bytes(data)
            rel = str(path.relative_to(self.media_root))
        return await self._insert_message(
            conversation_id, sender_id, kind, body="", media_path=rel, media_url=remote_url,
            media_mime=mime[:120], media_size=len(data), expires_at=expires, msg_id=msg_id,
        )

    async def _insert_message(self, conversation_id: str, sender_id: str, kind: str, *, body: str = "", track_id: str | None = None,
                              media_path: str | None = None, media_url: str | None = None, media_mime: str | None = None,
                              media_size: int | None = None, expires_at: int | None = None, msg_id: str | None = None) -> dict[str, Any]:
        await self._assert_member(conversation_id, sender_id)
        now = _now()
        msg_id = msg_id or _id("msg")

        def tx(conn):
            conn.execute(
                """
                INSERT INTO dm_message(id,conversation_id,sender_id,kind,body,track_id,media_path,media_url,media_mime,media_size,expires_at,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (msg_id, conversation_id, sender_id, kind, body, track_id, media_path, media_url, media_mime, media_size, expires_at, now),
            )
            conn.execute("UPDATE dm_conversation SET updated_at=? WHERE id=?", (now, conversation_id))
            conn.execute("UPDATE dm_participant SET last_read_at=? WHERE conversation_id=? AND user_id=?", (now, conversation_id, sender_id))
        await self.db.write(tx)
        resolved_url = media_url or (f"/api/v1/dm/media/{msg_id}" if media_path else None)
        return {
            "id": msg_id, "conversation_id": conversation_id, "sender_id": sender_id, "kind": kind,
            "body": body, "track_id": track_id,
            "media_url": resolved_url,
            "media_mime": media_mime, "media_size": media_size, "expires_at": expires_at,
            "expired": False, "created_at": now,
        }

    async def mark_read(self, conversation_id: str, user_id: str) -> None:
        now = _now()
        await self.db.write(
            lambda conn: conn.execute(
                "UPDATE dm_participant SET last_read_at=? WHERE conversation_id=? AND user_id=?",
                (now, conversation_id, user_id),
            )
        )

    async def get_media(self, message_id: str, user_id: str) -> tuple[Path, str]:
        row = await self.db.read(
            lambda conn: conn.execute(
                """
                SELECT m.media_path, m.media_mime, m.expires_at, m.conversation_id
                FROM dm_message m
                JOIN dm_participant p ON p.conversation_id=m.conversation_id AND p.user_id=?
                WHERE m.id=?
                """,
                (user_id, message_id),
            ).fetchone()
        )
        if not row or not row["media_path"]:
            raise ValueError("not found")
        if row["expires_at"] and int(row["expires_at"]) <= _now():
            raise ValueError("expired")
        path = (self.media_root / row["media_path"]).resolve()
        if self.media_root.resolve() not in path.parents:
            raise ValueError("not found")
        if not path.exists():
            raise ValueError("not found")
        return path, row["media_mime"] or "application/octet-stream"

    async def _assert_member(self, conversation_id: str, user_id: str) -> None:
        row = await self.db.read(
            lambda conn: conn.execute(
                "SELECT 1 FROM dm_participant WHERE conversation_id=? AND user_id=?",
                (conversation_id, user_id),
            ).fetchone()
        )
        if not row:
            raise ValueError("conversation not found")

    async def cleanup_expired_media(self) -> int:
        now = _now()
        rows = await self.db.read(
            lambda conn: conn.execute(
                "SELECT id, media_path FROM dm_message WHERE expires_at IS NOT NULL AND expires_at <= ? AND media_path IS NOT NULL",
                (now,),
            ).fetchall()
        )
        removed = 0
        for r in rows:
            try:
                path = (self.media_root / r["media_path"]).resolve()
                if self.media_root.resolve() in path.parents and path.exists():
                    path.unlink()
                    removed += 1
            except Exception:
                pass
        if rows:
            await self.db.write(
                lambda conn: conn.executemany(
                    "UPDATE dm_message SET media_path=NULL, media_mime=NULL, media_size=NULL WHERE id=?",
                    [(r["id"],) for r in rows],
                )
            )
        return removed
