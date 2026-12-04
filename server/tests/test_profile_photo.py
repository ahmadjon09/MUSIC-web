"""Profile photos over HTTP: upload, re-crop, three sizes, and removing one.

The bytes are real: a generated image is encoded, sent as a multipart form, and the
answer is decoded again to check the crop, the square and the size. Nothing here touches
the network.
"""

from __future__ import annotations

import asyncio
import io
import os
from typing import Any

import pytest
from PIL import Image

from src.services.profile_photo import (
    Crop,
    PhotoRejected,
    PhotoStore,
    parse_crop,
    photo_url,
    render,
    sniff_image,
)

from .conftest import Stack


def png(width: int, height: int, colour: tuple[int, int, int] = (180, 40, 60)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), colour).save(buffer, format="PNG")
    return buffer.getvalue()


def gradient(width: int, height: int) -> bytes:
    """A photo where every pixel differs, so a crop is visible in the bytes."""
    image = Image.new("RGB", (width, height))
    image.putdata([((x * 255) // max(1, width - 1), (y * 255) // max(1, height - 1), 90) for y in range(height) for x in range(width)])
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def opened(data: bytes) -> Image.Image:
    return Image.open(io.BytesIO(data))


# --------------------------------------------------------------------------- #
# the pure part
# --------------------------------------------------------------------------- #
class TestRender:
    def test_three_square_jpegs_at_the_published_sizes(self) -> None:
        rendered, digest = render(png(900, 600), Crop())
        assert set(rendered) == {"sm", "md", "lg"}
        assert {name: opened(body).size for name, body in rendered.items()} == {
            "sm": (64, 64),
            "md": (160, 160),
            "lg": (512, 512),
        }
        assert all(body[:3] == b"\xff\xd8\xff" for body in rendered.values())
        assert len(digest) == 16

    def test_the_same_photo_renders_to_the_same_version(self) -> None:
        data = gradient(400, 400)
        assert render(data, Crop())[1] == render(data, Crop())[1]
        # A crop is part of the version: reframing the same file is a new photo.
        assert render(data, Crop())[1] != render(data, Crop(0.1, 0.1, 0.5))[1]

    def test_a_crop_is_cut_from_the_full_resolution_image(self) -> None:
        # Left half red, right half blue: which half is inside the crop is visible.
        source = Image.new("RGB", (400, 200), (220, 30, 30))
        source.paste(Image.new("RGB", (200, 200), (30, 30, 220)), (200, 0))
        buffer = io.BytesIO()
        source.save(buffer, format="PNG")

        right, _ = render(buffer.getvalue(), Crop(x=0.5, y=0.0, side=0.5))
        pixel = opened(right["lg"]).getpixel((256, 256))
        assert pixel[2] > pixel[0], pixel  # blue, not red

        left, _ = render(buffer.getvalue(), Crop(x=0.0, y=0.0, side=0.5))
        pixel = opened(left["lg"]).getpixel((256, 256))
        assert pixel[0] > pixel[2], pixel

    def test_metadata_is_stripped_by_re_encoding(self) -> None:
        buffer = io.BytesIO()
        image = Image.new("RGB", (300, 300), (10, 200, 10))
        exif = image.getexif()
        exif[0x010F] = "CameraMake"  # Make
        exif[0x0110] = "CameraModel"  # Model
        image.save(buffer, format="JPEG", exif=exif)
        rendered, _ = render(buffer.getvalue(), Crop())
        tags = opened(rendered["lg"]).getexif()
        assert not tags, dict(tags)

    def test_a_tiny_photo_is_refused_rather_than_blurred(self) -> None:
        with pytest.raises(PhotoRejected) as caught:
            render(png(40, 40), Crop())
        assert "too small" in caught.value.message

    def test_something_that_is_not_an_image_is_refused(self) -> None:
        with pytest.raises(PhotoRejected) as caught:
            render(b"<html>not a photo</html>", Crop())
        assert "not a photo" in caught.value.message

    def test_a_truncated_image_is_refused_cleanly(self) -> None:
        body = png(300, 300)
        with pytest.raises(PhotoRejected):
            render(body[: len(body) // 3], Crop())

    def test_sniffing_uses_the_bytes_not_the_name(self) -> None:
        assert sniff_image(png(10, 10)) == "image/png"
        assert sniff_image(b"GIF89a" + b"\x00" * 20) == "image/gif"
        assert sniff_image(b"not an image") is None


class TestCrop:
    def test_defaults_to_the_whole_image(self) -> None:
        assert parse_crop() == Crop(0.0, 0.0, 1.0)

    def test_values_are_clamped_into_the_image(self) -> None:
        assert parse_crop(0.9, 0.9, 0.5) == Crop(0.5, 0.5, 0.5)
        assert parse_crop(-1, -1, 2) == Crop(0.0, 0.0, 1.0)

    def test_junk_falls_back_instead_of_failing(self) -> None:
        assert parse_crop("abc", None, float("nan")) == Crop(0.0, 0.0, 1.0)
        assert parse_crop(object(), [], {}) == Crop(0.0, 0.0, 1.0)


# --------------------------------------------------------------------------- #
# over HTTP
# --------------------------------------------------------------------------- #
def upload(stack: Stack, token: str, body: bytes, **crop: Any):
    data = {key: str(value) for key, value in crop.items()}
    return stack.client.post(
        "/api/v1/me/photo",
        files={"file": ("photo.png", body, "image/png")},
        data=data,
        headers=stack.auth(token),
    )


class TestPhotoOverHttp:
    def test_uploading_replaces_the_generated_avatar(self, stack: Stack) -> None:
        token = stack.register()["token"]

        response = upload(stack, token, png(600, 400), x=0.0, y=0.1, side=0.8)
        assert response.status_code == 200, response.text
        user = response.json()
        assert user["has_photo"] is True
        assert user["avatar_style"] == "photo"
        assert user["avatar_url"].startswith(f"/api/v1/profile/photo/{user['id']}/md.jpg?v=")

        # Every later read of the account carries the same version.
        me = stack.client.get("/api/v1/me", headers=stack.auth(token)).json()
        assert me["user"]["avatar_url"] == user["avatar_url"]

    def test_the_photo_is_served_at_three_sizes(self, stack: Stack) -> None:
        token = stack.register()["token"]
        user = upload(stack, token, png(800, 800)).json()
        base = user["avatar_url"].split("?")[0].rsplit("/", 1)[0]
        version = user["avatar_url"].split("?v=")[1]
        for size, pixels in (("sm", 64), ("md", 160), ("lg", 512)):
            got = stack.client.get(f"{base}/{size}.jpg?v={version}", headers=stack.headers)
            assert got.status_code == 200, got.text
            assert got.headers["content-type"] == "image/jpeg"
            assert got.headers["cache-control"].endswith("immutable")
            assert opened(got.content).size == (pixels, pixels)

    def test_the_etag_answers_a_repeat_view_with_304(self, stack: Stack) -> None:
        token = stack.register()["token"]
        url = upload(stack, token, png(500, 500)).json()["avatar_url"]
        first = stack.client.get(url, headers=stack.headers)
        etag = first.headers["etag"]
        again = stack.client.get(url, headers={**stack.headers, "If-None-Match": etag})
        assert again.status_code == 304
        assert again.content == b""

    def test_a_stray_size_or_account_is_a_404(self, stack: Stack) -> None:
        token = stack.register()["token"]
        user_id = upload(stack, token, png(400, 400)).json()["id"]
        assert stack.client.get(f"/api/v1/profile/photo/{user_id}/huge.jpg", headers=stack.headers).status_code == 404
        assert stack.client.get("/api/v1/profile/photo/0000000000/md.jpg", headers=stack.headers).status_code == 404
        assert stack.client.get("/api/v1/profile/photo/..%2F..%2Fetc/md.jpg", headers=stack.headers).status_code == 404

    def test_a_bad_file_gets_a_sentence_not_a_stack_trace(self, stack: Stack) -> None:
        token = stack.register()["token"]
        response = upload(stack, token, b"<html>nope</html>")
        assert response.status_code == 400
        body = response.json()["error"]
        assert body["code"] == "invalid_request"
        assert "not a photo" in body["message"]
        assert body["field"] == "photo"

    def test_a_photo_needs_a_signed_in_account(self, stack: Stack) -> None:
        response = stack.client.post(
            "/api/v1/me/photo", files={"file": ("p.png", png(300, 300), "image/png")}, headers=stack.headers
        )
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "auth_required"

    def test_uploading_without_a_file_says_so(self, stack: Stack) -> None:
        token = stack.register()["token"]
        response = stack.client.post("/api/v1/me/photo", data={"x": "0"}, headers=stack.auth(token))
        assert response.status_code == 400

    def test_removing_the_photo_restores_the_generated_avatar(self, stack: Stack) -> None:
        token = stack.register()["token"]
        user = upload(stack, token, png(320, 320)).json()
        photo_url_before = user["avatar_url"]

        removed = stack.client.delete("/api/v1/me/photo", headers=stack.auth(token))
        assert removed.status_code == 200
        back = removed.json()
        assert back["has_photo"] is False
        assert back["avatar_style"] == "generated"
        assert "/api/v1/avatar/" in back["avatar_url"]
        # The old address stops answering instead of showing a deleted photo.
        assert stack.client.get(photo_url_before, headers=stack.headers).status_code == 404

    def test_uploading_twice_keeps_one_photo_per_account(self, stack: Stack) -> None:
        token = stack.register()["token"]
        first = upload(stack, token, png(300, 300, (10, 10, 200))).json()
        second = upload(stack, token, png(300, 300, (200, 10, 10))).json()
        assert first["avatar_url"] != second["avatar_url"]  # a new version, so a new address
        sizes = os.listdir(os.path.join(stack.services.accounts.photos.root, second["id"]))
        assert sorted(sizes) == ["digest", "hosted", "lg.jpg", "md.jpg", "sm.jpg"]

    def test_deleting_the_account_leaves_no_photo_behind(self, stack: Stack) -> None:
        registered = stack.register()
        token = registered["token"]
        user = upload(stack, token, png(300, 300)).json()
        directory = os.path.join(stack.services.accounts.photos.root, user["id"])
        assert os.path.isdir(directory)

        assert stack.client.post(
            "/api/v1/me/delete", json={"password": "correct horse battery"}, headers=stack.auth(token)
        ).status_code == 200
        assert not os.path.exists(directory)
        assert stack.client.get(f"/api/v1/profile/photo/{user['id']}/md.jpg", headers=stack.headers).status_code == 404


# --------------------------------------------------------------------------- #
# one device, one sign-in
# --------------------------------------------------------------------------- #
class TestDeviceTokens:
    def test_signing_in_again_on_the_same_device_replaces_its_token(self, stack: Stack) -> None:
        stack.register("ada@example.com")
        device = {"X-Device-Id": "device-aaaaaaaa"}
        first = stack.client.post(
            "/api/v1/auth/login",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers={**stack.headers, **device},
        ).json()["token"]
        second = stack.client.post(
            "/api/v1/auth/login",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers={**stack.headers, **device},
        ).json()["token"]
        assert first != second
        assert stack.client.get("/api/v1/me", headers={**stack.headers, "X-Auth-Token": first}).status_code == 401
        assert stack.client.get("/api/v1/me", headers={**stack.headers, "X-Auth-Token": second}).status_code == 200

    def test_a_second_device_stays_signed_in(self, stack: Stack) -> None:
        stack.register("ada@example.com")
        tokens = []
        for device in ("phone-000001", "laptop-00002"):
            tokens.append(
                stack.client.post(
                    "/api/v1/auth/login",
                    json={"email": "ada@example.com", "password": "correct horse battery"},
                    headers={**stack.headers, "X-Device-Id": device},
                ).json()["token"]
            )
        for token in tokens:
            assert stack.client.get("/api/v1/me", headers={**stack.headers, "X-Auth-Token": token}).status_code == 200

    def test_a_nonsense_device_header_is_ignored(self, stack: Stack) -> None:
        stack.register("ada@example.com")
        response = stack.client.post(
            "/api/v1/auth/login",
            json={"email": "ada@example.com", "password": "correct horse battery"},
            headers={**stack.headers, "X-Device-Id": "spaces are not allowed here"},
        )
        assert response.status_code == 200


# --------------------------------------------------------------------------- #
# the store on its own
# --------------------------------------------------------------------------- #
class TestPhotoStore:
    def test_it_never_touches_a_path_outside_a_user_directory(self, tmp_path: Any) -> None:
        store = PhotoStore(str(tmp_path))
        for bad in ("../etc", "ABC", "", "a/b"):
            # Deleting is forgiving (there is nothing to delete), reading and writing are not.
            store.delete(bad)
            with pytest.raises(PhotoRejected):
                store.read(bad, "md")
            with pytest.raises(PhotoRejected):
                store.save(bad, {}, "0")
        assert list(tmp_path.iterdir()) == []

    def test_a_missing_photo_reads_as_none(self, tmp_path: Any) -> None:
        store = PhotoStore(str(tmp_path))
        assert store.read("0123456789abcdef", "md") is None
        assert store.digest("0123456789abcdef") is None
        assert store.exists("0123456789abcdef") is False

    @pytest.mark.asyncio
    async def test_writes_are_atomic_and_replace_the_previous_file(self, tmp_path: Any) -> None:
        store = PhotoStore(str(tmp_path))
        user_id = "0123456789abcdef"
        first, digest = await asyncio.to_thread(render, png(200, 200), Crop())
        store.save(user_id, first, digest)
        assert store.digest(user_id) == digest

        second, digest_two = await asyncio.to_thread(render, png(200, 200, (0, 120, 0)), Crop())
        store.save(user_id, second, digest_two)
        assert store.digest(user_id) == digest_two
        assert store.read(user_id, "lg")[0] == second["lg"]
        assert sorted(os.listdir(os.path.join(str(tmp_path), user_id))) == ["digest", "hosted", "lg.jpg", "md.jpg", "sm.jpg"]

    def test_the_address_is_versioned_by_the_digest(self) -> None:
        assert photo_url("abc12345", None) is None
        assert photo_url("abc12345", "deadbeef", "sm") == "/api/v1/profile/photo/abc12345/sm.jpg?v=deadbeef"
