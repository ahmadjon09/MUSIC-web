"""Tests for PostgreSQL SQL translation, CompatRow, Database.from_settings, and ImgBBService."""

from __future__ import annotations

import io
import json
import os
from typing import Any

import httpx
import pytest
from PIL import Image

os.environ.setdefault("SESSION_SECRET", "pg-test-secret")
os.environ.setdefault("LOG_JSON", "false")

from src.core.cache import SwrCache  # noqa: E402
from src.core.config import Settings  # noqa: E402
from src.core.db import CompatRow, Database, translate_sql_for_pg  # noqa: E402
from src.services.imgbb import ImgBBService, is_imgbb_url  # noqa: E402


def _make_jpeg(size: tuple[int, int] = (64, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, (40, 120, 200)).save(buf, format="JPEG")
    return buf.getvalue()


class TestSqlTranslation:
    def test_translates_placeholders_outside_literals(self) -> None:
        sql = "SELECT * FROM users WHERE email = ? AND bio != 'what?' AND id = ?"
        assert translate_sql_for_pg(sql) == "SELECT * FROM users WHERE email = %s AND bio != 'what?' AND id = %s"

    def test_escapes_literal_percent_signs(self) -> None:
        sql = "SELECT * FROM users WHERE name LIKE '%foo%' AND email = ?"
        assert translate_sql_for_pg(sql) == "SELECT * FROM users WHERE name LIKE '%%foo%%' AND email = %s"

    def test_translates_insert_or_ignore_and_returning_compat(self) -> None:
        sql = "INSERT OR IGNORE INTO likes(user_id, track_id) VALUES (?,?)"
        out = translate_sql_for_pg(sql)
        assert "INSERT INTO likes(user_id, track_id) VALUES (%s,%s) ON CONFLICT DO NOTHING" == out


class TestCompatRow:
    def test_supports_mapping_index_and_dict(self) -> None:
        row = CompatRow(["id", "email", "role"], ("u1", "a@b.com", "user"))
        assert row["id"] == "u1"
        assert row[1] == "a@b.com"
        assert list(row.keys()) == ["id", "email", "role"]
        assert dict(row) == {"id": "u1", "email": "a@b.com", "role": "user"}
        assert "email" in row


class TestDatabaseFactory:
    def test_from_settings_uses_sqlite_only_in_test_environment(self, tmp_path: Any) -> None:
        cfg = Settings(session_secret="x", environment="test", db_path=str(tmp_path / "local.db"), database_url="")
        db = Database.from_settings(cfg)
        assert db.backend == "sqlite"
        assert db.read_sync(lambda c: c.execute("SELECT COUNT(*) FROM users").fetchone()[0]) == 0
        db.close()

    def test_from_settings_refuses_local_sqlite_in_production(self) -> None:
        cfg = Settings(session_secret="x", environment="production", database_url="")
        with pytest.raises(RuntimeError, match="local SQLite is disabled"):
            Database.from_settings(cfg)

    def test_from_settings_refuses_non_postgres_url(self) -> None:
        cfg = Settings(session_secret="x", environment="production", database_url="sqlite:///tmp/a.db")
        with pytest.raises(RuntimeError, match="PostgreSQL URL"):
            Database.from_settings(cfg)

    @pytest.mark.parametrize("env_name", ["DB_URL", "DATABASE_URL", "POSTGRES_URL", "NEON_DATABASE_URL"])
    def test_settings_accepts_db_url_aliases(self, monkeypatch: pytest.MonkeyPatch, env_name: str) -> None:
        from src.core.config import get_settings

        for key in ("DB_URL", "DATABASE_URL", "POSTGRES_URL", "NEON_DATABASE_URL"):
            monkeypatch.delenv(key, raising=False)
        monkeypatch.setenv(env_name, "postgresql://user:pass@ep-cool-pooler.neon.tech:5432/neondb?sslmode=require")
        get_settings.cache_clear()
        try:
            cfg = get_settings()
            assert cfg.database_url == "postgresql://user:pass@ep-cool-pooler.neon.tech:5432/neondb?sslmode=require"
        finally:
            get_settings.cache_clear()

    def test_settings_accepts_imgbb_key_alias(self, monkeypatch: pytest.MonkeyPatch) -> None:
        from src.core.config import get_settings

        monkeypatch.delenv("IMGBB_API_KEY", raising=False)
        monkeypatch.setenv("IMGBB_KEY", "imgbb-secret-123")
        get_settings.cache_clear()
        try:
            cfg = get_settings()
            assert cfg.imgbb_api_key == "imgbb-secret-123"
        finally:
            get_settings.cache_clear()


class TestImgBBService:
    def test_is_imgbb_url_validates_strictly(self) -> None:
        assert is_imgbb_url("https://i.ibb.co/abc123/avatar.jpg")
        assert is_imgbb_url("https://ibb.co/abc123")
        assert not is_imgbb_url("http://i.ibb.co/abc123/avatar.jpg")
        assert not is_imgbb_url("https://evil.example/i.ibb.co/a.jpg")
        assert not is_imgbb_url("")

    async def test_upload_succeeds_and_returns_urls(self) -> None:
        seen: list[httpx.Request] = []

        def handler(req: httpx.Request) -> httpx.Response:
            seen.append(req)
            return httpx.Response(200, json={
                "success": True,
                "data": {
                    "url": "https://i.ibb.co/xyz/cover.jpg",
                    "display_url": "https://i.ibb.co/xyz/cover.jpg",
                    "delete_url": "https://ibb.co/xyz/del",
                    "id": "xyz",
                },
            })

        cfg = Settings(session_secret="x", imgbb_api_key="test-imgbb-key")
        svc = ImgBBService(cfg, transport=httpx.MockTransport(handler))
        assert svc.enabled
        res = await svc.upload(_make_jpeg(), name="cover", expiration=3600)
        await svc.close()
        assert res is not None
        assert res.url == "https://i.ibb.co/xyz/cover.jpg"
        assert res.delete_url == "https://ibb.co/xyz/del"
        assert len(seen) == 1
        assert "test-imgbb-key" in seen[0].content.decode("utf-8", "ignore")

    async def test_disabled_when_api_key_missing(self) -> None:
        svc = ImgBBService(Settings(session_secret="x", imgbb_api_key=""))
        assert not svc.enabled
        assert await svc.upload(_make_jpeg()) is None


class TestMediaImageEndpoint:
    def test_uploads_playlist_cover_with_imgbb_or_data_fallback(self, stack: Any) -> None:
        auth = stack.register("cover@example.com")
        jpeg = _make_jpeg((160, 160))
        res = stack.client.post(
            "/api/v1/media/image",
            headers=stack.auth(auth["token"]),
            files={"file": ("cover.jpg", jpeg, "image/jpeg")},
        )
        assert res.status_code == 200, res.text
        url = res.json()["url"]
        assert url.startswith("data:image/jpeg;base64,") or is_imgbb_url(url)

    def test_upload_uses_imgbb_when_configured(self, stack: Any) -> None:
        auth = stack.register("cover2@example.com")
        cfg = Settings(session_secret="stack-test-secret", imgbb_api_key="k123")
        imgbb = ImgBBService(
            cfg,
            transport=httpx.MockTransport(
                lambda _req: httpx.Response(200, json={
                    "success": True,
                    "data": {"url": "https://i.ibb.co/abc/pl.jpg", "delete_url": "https://ibb.co/abc/d", "id": "abc"},
                })
            ),
        )
        stack.services.imgbb = imgbb
        res = stack.client.post(
            "/api/v1/media/image",
            headers=stack.auth(auth["token"]),
            files={"file": ("cover.jpg", _make_jpeg((160, 160)), "image/jpeg")},
        )
        assert res.status_code == 200, res.text
        assert res.json()["url"] == "https://i.ibb.co/abc/pl.jpg"

    def test_upload_rejects_in_production_without_imgbb_key(self, stack: Any) -> None:
        auth = stack.register("cover3@example.com")
        stack.services.settings = Settings(session_secret="stack-test-secret", environment="production", imgbb_api_key="")
        stack.services.imgbb = ImgBBService(stack.services.settings)
        res = stack.client.post(
            "/api/v1/media/image",
            headers=stack.auth(auth["token"]),
            files={"file": ("cover.jpg", _make_jpeg((160, 160)), "image/jpeg")},
        )
        assert res.status_code == 400

    async def test_profile_photo_and_dm_image_save_to_imgbb_without_local_disk(self, tmp_path: Any) -> None:
        from src.services.accounts import AccountService
        from src.services.dm import DMService

        cfg = Settings(
            session_secret="x",
            environment="production",
            data_dir=str(tmp_path / "data"),
            imgbb_api_key="k123",
        )
        imgbb = ImgBBService(
            cfg,
            transport=httpx.MockTransport(
                lambda _req: httpx.Response(200, json={
                    "success": True,
                    "data": {"url": "https://i.ibb.co/up/img.jpg", "delete_url": "https://ibb.co/up/del", "id": "up"},
                })
            ),
        )
        db = Database(":memory:")
        accounts = AccountService(db, cfg, imgbb=imgbb)
        dm = DMService(db, cfg, imgbb=imgbb)
        u1, _, _ = await accounts.register("one@example.com", "correct horse battery")
        u2, _, _ = await accounts.register("two@example.com", "correct horse battery")
        updated = await accounts.set_photo(u1.id, _make_jpeg((160, 160)))
        assert updated.avatar_url == "https://i.ibb.co/up/img.jpg"
        assert not accounts.photos.exists(u1.id)

        conv = await dm.get_or_create_direct(u1.id, u2.id)
        msg = await dm.send_media(conv["id"], u1.id, kind="image", data=_make_jpeg((160, 160)), mime="image/jpeg", filename="pic.jpg")
        assert msg["media_url"] == "https://i.ibb.co/up/img.jpg"
        assert not dm.media_root.exists()
        db.close()


class TestSwrCacheStats:
    def test_stats_and_pruning(self) -> None:
        now = [100.0]
        cache = SwrCache(10, stale=5, max_items=4, clock=lambda: now[0])
        cache.set("a", 1)
        assert cache.get("a") == (True, 1, False)
        assert cache.get("missing") == (False, None, False)
        now[0] = 112.0
        assert cache.get("a") == (True, 1, True)
        now[0] = 130.0
        assert cache._prune_expired() == 1
        assert cache.stats() == {"size": 0, "hits": 1, "stale_hits": 1, "misses": 1}
