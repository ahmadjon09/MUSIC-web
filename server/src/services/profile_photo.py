"""Profile photos: a listener's own picture, stored here and cropped here.

Accounts used to have only generated vector avatars (``services/avatar.py``). A listener
can now pick a photo instead, and this module is the whole of that feature on the
server:

* **Upload** accepts one image (JPEG, PNG, WebP or HEIC/HEIF when the platform can
  decode it), bounded by size before it is read and by pixels before it is decoded, so
  a decompression bomb costs a refusal rather than memory. Everything that is not an
  allowed image is refused with a message a person can act on.
* **Crop** is the browser's already-zoomed square, re-checked here: the client sends the
  part of the original it wants (a fraction of width and height, plus a zoom), and the
  server cuts it again from the full-resolution file. Trusting the client's crop would
  let it ask for a 1-pixel square upscaled to 512, so the crop is clamped to the image.
* **Storage** is three square JPEGs per account (64, 160, 512) on the durable data
  volume, one directory per account. Writes are atomic (temp file then ``os.replace``)
  so a half-written photo can never be served, and the previous file is replaced, so an
  account owns at most one photo.
* **Reading** is ``GET /api/v1/profile/photo/{user_id}/{size}.jpg``: a plain image URL,
  like ``/art`` and ``/avatar``, gated on the page's Origin rather than a header because
  ``<img>`` cannot send one. Deleted accounts leave nothing behind because
  ``delete_account`` removes the directory.

The bytes are re-encoded whatever was uploaded, so no EXIF (a GPS position, a camera
serial, a thumbnail of the original) ever leaves this server.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import io
import json
import logging
import os
import re
import shutil
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    from ..core.config import Settings

log = logging.getLogger("auralis.photo")

try:  # pragma: no cover - exercised by import in tests
    from PIL import Image, ImageOps, UnidentifiedImageError

    PIL_AVAILABLE = True
except Exception:  # noqa: BLE001 - a Space without Pillow still runs; it just has no uploads
    Image = None  # type: ignore[assignment]
    ImageOps = None  # type: ignore[assignment]
    UnidentifiedImageError = Exception  # type: ignore[misc,assignment]
    PIL_AVAILABLE = False

USER_ID = re.compile(r"^[0-9a-f]{8,32}$")
SIZES = {"sm": 64, "md": 160, "lg": 512}
JPEG_QUALITY = 86

#: Pillow refuses anything larger than this on its own before decoding; stated here so
#: the limit is one number, and checked before ``Image.open`` as well.
MAX_PIXELS = 40_000_000
MAX_UPLOAD_BYTES = 12 * 1024 * 1024
#: A source smaller than this makes a blurry 512px avatar; say so instead of upscaling.
MIN_SIDE = 96

_ACCEPTED = {"JPEG", "PNG", "WEBP", "GIF", "HEIF", "AVIF"}


class PhotoRejected(Exception):
    """The uploaded bytes are not a usable profile photo. The message is for a person."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class Crop:
    """The square the listener framed, as fractions of the source image.

    ``x``/``y`` are the top-left corner of the crop box in 0..1 of the source, ``side``
    is its length as a fraction of the *shorter* edge, so a square box always fits.
    """

    x: float = 0.0
    y: float = 0.0
    side: float = 1.0

    def clamped(self) -> "Crop":
        side = min(1.0, max(0.05, self.side))
        x = min(1.0 - side, max(0.0, self.x))
        y = min(1.0 - side, max(0.0, self.y))
        return Crop(round(x, 4), round(y, 4), round(side, 4))


def parse_crop(x: object = None, y: object = None, side: object = None) -> Crop:
    """Read the crop the browser sent, falling back to the whole image."""

    def number(value: object) -> float | None:
        try:
            number_value = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return None
        if number_value != number_value or number_value in (float("inf"), float("-inf")):  # NaN / inf
            return None
        return number_value

    return Crop(
        number(x) if number(x) is not None else 0.0,
        number(y) if number(y) is not None else 0.0,
        number(side) if number(side) is not None else 1.0,
    ).clamped()


def sniff_image(data: bytes) -> str | None:
    """The image type the bytes really are (never what a header claims)."""
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[4:8] == b"ftyp":
        brand = data[8:12]
        if brand in (b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"):
            return "image/heic"
        if brand in (b"avif", b"avis"):
            return "image/avif"
    return None


def _version(frame: "Image.Image") -> str:
    """What makes this photo different from the last one for the same account.

    Computed from the pixel data rather than the encoded file, so the same photograph
    always gets the same address even though a JPEG encoder is not bit-for-bit stable.
    """
    digest = hashlib.blake2b(digest_size=8)
    digest.update(b"|photo|")
    digest.update(frame.size[0].to_bytes(4, "big"))
    digest.update(frame.size[1].to_bytes(4, "big"))
    digest.update(frame.tobytes())
    return digest.hexdigest()


def _square(image: "Image.Image", crop: Crop) -> "Image.Image":
    """Cut the requested square out of ``image`` and resample it to the largest size."""
    width, height = image.size
    # ``side`` is a fraction of the shorter edge, so the box always fits inside both.
    short = min(width, height)
    box_side = max(1, round(short * crop.side))
    left = round(width * crop.x)
    top = round(height * crop.y)
    left = min(max(0, left), max(0, width - box_side))
    top = min(max(0, top), max(0, height - box_side))
    box = (left, top, left + box_side, top + box_side)
    square = image.crop(box)
    largest = SIZES["lg"]
    resampling = getattr(Image, "Resampling", Image).LANCZOS
    if square.size != (largest, largest):
        square = square.resize((largest, largest), resampling)
    return square


def _encode(square: "Image.Image", size: int) -> bytes:
    resampling = getattr(Image, "Resampling", Image).LANCZOS
    frame = square if square.size == (size, size) else square.resize((size, size), resampling)
    buffer = io.BytesIO()
    # RGB, no alpha and no metadata: a JPEG of exactly what was framed.
    frame.convert("RGB").save(buffer, format="JPEG", quality=JPEG_QUALITY, optimize=True, progressive=True)
    return buffer.getvalue()


def render(data: bytes, crop: Crop) -> tuple[dict[str, bytes], str]:
    """Decode ``data``, cut ``crop`` out of it, and return one JPEG per size.

    Raises ``PhotoRejected`` with a sentence a listener can act on. Blocking work: call
    it from a thread.
    """
    if not data:
        raise PhotoRejected("Choose a photo to upload.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise PhotoRejected(f"That photo is too large. Choose one under {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.")
    if sniff_image(data) is None:
        raise PhotoRejected("That file is not a photo. Choose a JPEG, PNG or WebP image.")
    if not PIL_AVAILABLE:  # pragma: no cover - the Space always installs Pillow
        raise PhotoRejected("Photo uploads are unavailable right now.")
    try:
        with Image.open(io.BytesIO(data)) as opened:
            if opened.format and opened.format.upper() not in _ACCEPTED:
                raise PhotoRejected("That file is not a photo. Choose a JPEG, PNG or WebP image.")
            width, height = opened.size
            if width * height > MAX_PIXELS:
                raise PhotoRejected("That photo has too many pixels. Try a smaller one.")
            if min(width, height) < MIN_SIDE:
                raise PhotoRejected("That photo is too small. Choose one at least 96 pixels wide.")
            # ``ImageOps.exif_transpose`` applies the camera's rotation and drops the tag,
            # so a portrait phone photo is not served on its side.
            upright = ImageOps.exif_transpose(opened) if ImageOps is not None else opened
            square = _square(upright.convert("RGB"), crop)
    except PhotoRejected:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise PhotoRejected("That file could not be read as a photo. Try another one.") from exc
    rendered = {name: _encode(square, size) for name, size in SIZES.items()}
    return rendered, _version(square)


def rerender(body: bytes) -> dict[str, bytes]:
    """Rebuild every size from the stored large square.

    The durable copy only has room for one file per account, so it keeps the 512px
    square and the two smaller ones are cut from it again after a restore: one round
    trip, and the result is identical to what the upload produced.
    """
    if not PIL_AVAILABLE:  # pragma: no cover - the Space always installs Pillow
        raise PhotoRejected("Photo uploads are unavailable right now.")
    try:
        with Image.open(io.BytesIO(body)) as opened:
            square = opened.convert("RGB")
            largest = SIZES["lg"]
            resampling = getattr(Image, "Resampling", Image).LANCZOS
            if square.size != (largest, largest):
                square = square.resize((largest, largest), resampling)
            return {name: _encode(square, size) for name, size in SIZES.items()}
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise PhotoRejected("That stored photo could not be read.") from exc


# --------------------------------------------------------------------------- #
# storage
# --------------------------------------------------------------------------- #
class PhotoStore:
    """The photo files on disk, one directory per account."""

    def __init__(self, root: str) -> None:
        self.root = root

    @classmethod
    def from_settings(cls, settings: "Settings") -> "PhotoStore":
        return cls(os.path.join(settings.data_dir or "/tmp/auralis", "profile-photos"))

    def _dir(self, user_id: str) -> str:
        if not USER_ID.fullmatch(user_id or ""):
            raise PhotoRejected("That account cannot have a photo.")
        return os.path.join(self.root, user_id)

    def exists(self, user_id: str) -> bool:
        try:
            return os.path.isfile(os.path.join(self._dir(user_id), "md.jpg"))
        except PhotoRejected:
            return False

    def read(self, user_id: str, size: str) -> tuple[bytes, bool] | None:
        """``(jpeg bytes, replaced_since_upload)`` for the cached copy, or ``None``.

        The second flag is what makes the address immutable: a photo uploaded now gets a
        different URL than the one before it, so the edge and the browser can keep the
        old bytes for a year and a new upload still appears at once.
        """
        directory = self._dir(user_id)
        try:
            with open(os.path.join(directory, f"{size}.jpg"), "rb") as handle:
                return handle.read(), True
        except OSError:
            return None

    def digest(self, user_id: str) -> str | None:
        try:
            with open(os.path.join(self._dir(user_id), "digest"), "r", encoding="ascii") as handle:
                return handle.read().strip() or None
        except OSError:
            return None

    def save(self, user_id: str, rendered: dict[str, bytes], digest: str,
             hosted: dict[str, str] | None = None) -> None:
        directory = self._dir(user_id)
        os.makedirs(directory, exist_ok=True)
        for name, body in rendered.items():
            target = os.path.join(directory, f"{name}.jpg")
            tmp = f"{target}.{os.getpid()}.tmp"
            with open(tmp, "wb") as handle:
                handle.write(body)
            os.replace(tmp, target)
        meta = os.path.join(directory, "digest")
        tmp = f"{meta}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="ascii") as handle:
            handle.write(digest)
        os.replace(tmp, meta)
        addresses = os.path.join(directory, "hosted")
        tmp = f"{addresses}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="ascii") as handle:
            handle.write(json.dumps(hosted or {}))
        os.replace(tmp, addresses)

    def hosted(self, user_id: str) -> dict[str, str]:
        """The address of each size on the image host, when the photo has one."""
        try:
            with open(os.path.join(self._dir(user_id), "hosted"), "r", encoding="ascii") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            return {}
        return {str(name): str(url) for name, url in data.items()} if isinstance(data, dict) else {}

    def export(self, user_id: str) -> tuple[bytes, str] | None:
        """``(largest jpeg, digest)``: everything the durable copy needs to keep a photo."""
        body = self.read(user_id, "lg")
        digest = self.digest(user_id)
        if body is None or digest is None:
            return None
        return body[0], digest

    def adopt(self, user_id: str, body: bytes, digest: str) -> bool:
        """Put a photo back from the durable copy. Blocking; call it from a thread.

        ``body`` is the 512px square the copy kept, so that file is written back byte for
        byte (a client holding it keeps the same address) and the two smaller sizes are
        cut from it again. Returns False when the bytes are not a usable photo, so one
        bad row cannot stop a restore; the caller decides whether to keep a local photo.
        """
        if not body or not digest:
            return False
        try:
            rendered = rerender(body)
        except PhotoRejected:
            return False
        rendered["lg"] = body
        try:
            self.save(user_id, rendered, digest)
        except (OSError, PhotoRejected):
            return False
        return True

    def delete(self, user_id: str) -> None:
        try:
            directory = self._dir(user_id)
        except PhotoRejected:
            return
        shutil.rmtree(directory, ignore_errors=True)

    def prune(self) -> int:
        """Remove temporary files left by an upload that died mid-write."""
        removed = 0
        try:
            entries = os.listdir(self.root)
        except OSError:
            return 0
        for entry in entries:
            if not entry.endswith(".tmp"):
                continue
            with contextlib.suppress(OSError):
                os.remove(os.path.join(self.root, entry))
                removed += 1
        return removed

    def size_bytes(self) -> int:
        total = 0
        for base, _dirs, files in os.walk(self.root):
            for name in files:
                with contextlib.suppress(OSError):
                    total += os.path.getsize(os.path.join(base, name))
        return total


def photo_url(user_id: str, digest: str | None, size: str = "md") -> str | None:
    """The address of a stored photo, versioned by its digest so it can be immutable."""
    if not digest:
        return None
    return f"/api/v1/profile/photo/{user_id}/{size}.jpg?v={digest}"


async def render_in_thread(data: bytes, crop: Crop) -> tuple[dict[str, bytes], str]:
    return await asyncio.to_thread(render, data, crop)
