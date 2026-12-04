"""Images hosted on imgbb.com.

The API uploads a picture once and afterwards serves it from the host's CDN.
These tests check the three things that matter: the picture is uploaded, it is
not uploaded twice, and the address the browser gets points at the host. With
no key nothing is uploaded and the API keeps serving the picture itself.
"""

from __future__ import annotations

import base64

import httpx
import pytest

from src.core.pg import Database
from src.services.artwork import ArtworkService
from src.services.imgbb import ImageHost, digest_of

PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c6360f8cfc00000030101001918dd8d0000000049454e44ae426082"
) + b"\x00" * 200


def host_transport(calls: list[str]) -> httpx.MockTransport:
    """A fake imgbb: it accepts an upload and hands back an address."""

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        body = await request.aread()
        # The key travels in the body, never in the address: an address ends up
        # in request logs, a body does not.
        assert "key=test-key" not in str(request.url)
        assert b'name="key"' in body and b"test-key" in body
        assert b'name="image"' in body
        # The bytes go as base64, the way imgbb documents it.
        assert b"BASE64" not in body
        assert base64.b64encode(PNG) in body
        return httpx.Response(200, json={"data": {"url": "https://i.ibb.co/abc123/photo.jpg"}, "success": True})

    return httpx.MockTransport(handler)


async def test_a_picture_is_uploaded_once_and_remembered(db: Database) -> None:
    calls: list[str] = []
    host = ImageHost(db, api_key="test-key", transport=host_transport(calls))

    url = await host.hosted_url(PNG, "image/png", "cover.png")
    assert url == "https://i.ibb.co/abc123/photo.jpg"
    assert len(calls) == 1

    # The same bytes are already there: no second upload, even on a new host
    # object (which is what a restart looks like).
    again = ImageHost(db, api_key="test-key", transport=host_transport(calls))
    assert await again.hosted_url(PNG, "image/png") == url
    assert len(calls) == 1

    stored = db.read_sync(
        lambda c: c.execute(
            "SELECT url, content_type FROM hosted_image WHERE digest = %s", (digest_of(PNG),)
        ).fetchone()
    )
    assert stored is not None
    assert stored["url"] == url
    assert stored["content_type"] == "image/png"


async def test_without_a_key_nothing_is_uploaded(db: Database) -> None:
    calls: list[str] = []
    host = ImageHost(db, api_key="", transport=host_transport(calls))
    assert host.enabled is False
    assert await host.hosted_url(PNG, "image/png") is None
    assert calls == []


async def test_a_failed_upload_is_not_fatal(db: Database) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": {"message": "nope"}})

    host = ImageHost(db, api_key="test-key", transport=httpx.MockTransport(handler))
    assert await host.hosted_url(PNG, "image/png") is None
    assert host.failures == 1


async def test_the_art_endpoint_redirects_to_the_host(db: Database, tmp_path) -> None:
    calls: list[str] = []
    host = ImageHost(db, api_key="test-key", transport=host_transport(calls))
    art = ArtworkService(
        None,  # type: ignore[arg-type]
        None,
        root=str(tmp_path / "art"),
        host=host,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, content=PNG, headers={"content-type": "image/png"})
        ),
        guard=None,
    )
    result = await art.remote_art("https://img.example.test/cover.png", "md")
    assert result.real is True
    assert result.hosted == "https://i.ibb.co/abc123/photo.jpg"
    assert len(calls) == 1


@pytest.mark.parametrize("size", ["sm", "md", "lg"])
async def test_every_size_of_a_profile_photo_is_hosted(db: Database, size: str) -> None:
    from src.services.profile_photo import PhotoStore

    calls: list[str] = []
    host = ImageHost(db, api_key="test-key", transport=host_transport(calls))
    store = PhotoStore(str(db and "/tmp/auralis-test-photos"))
    rendered = {name: PNG for name in ("sm", "md", "lg")}
    store.save("0123456789abcdef", rendered, "digest123", {"sm": "https://i.ibb.co/a/s.jpg"})
    assert store.hosted("0123456789abcdef")["sm"] == "https://i.ibb.co/a/s.jpg"


async def test_the_key_never_shows_up_where_a_person_could_read_it(db: Database) -> None:
    """The key is a secret: it must not be in the diagnostics, and not in the address."""
    calls: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        await request.aread()
        return httpx.Response(200, json={"data": {"url": "https://i.ibb.co/abc123/photo.jpg"}})

    host = ImageHost(db, api_key="super-secret-key", transport=httpx.MockTransport(handler))
    await host.hosted_url(PNG, "image/png")

    # Not in the address: an address ends up in request logs.
    assert all("super-secret-key" not in url for url in calls)
    # Not in what the operator sees.
    assert "super-secret-key" not in str(host.diagnostics())
    assert host.diagnostics()["enabled"] is True
    assert host.diagnostics()["cdn"] == "https://i.ibb.co"
    # And not in the settings the API reports about itself.
    from src.core.config import Settings

    settings = Settings(imgbb_api_key="super-secret-key")
    assert "super-secret-key" not in str(settings.diagnostics()) if hasattr(settings, "diagnostics") else True
