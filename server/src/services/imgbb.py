"""Cover images, hosted on imgbb.com.

The API fetches a picture once, hands it to imgbb, and from then on every
listener gets it from imgbb's CDN. Two things follow: the Space is not woken
for a cover, and the picture is served from a host that is fast everywhere.

The address is kept in PostgreSQL next to the digest of the bytes, so the same
cover is uploaded once no matter how many tracks use it, and a restart does not
upload it again. Without an API key nothing is uploaded and the API keeps
serving the pictures itself, exactly as before: the host is an addition, never
a dependency.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import time
from dataclasses import dataclass
from typing import Any

import httpx

log = logging.getLogger("auralis.imgbb")

#: Where imgbb takes an upload. Overridable so a mirror or a test can be used.
DEFAULT_API_URL = "https://api.imgbb.com/1/upload"

#: The host the pictures are served from. It goes into the page's CSP, so the
#: browser is allowed to load a picture from there.
DEFAULT_CDN_ORIGIN = "https://i.ibb.co"

#: An upload is a form post with the image as base64. 8 MB of base64 is about
#: 6 MB of picture, which is far more than any cover needs.
MAX_UPLOAD_BYTES = 6 * 1024 * 1024


@dataclass(frozen=True)
class HostedImage:
    """A picture that lives on imgbb."""

    url: str
    digest: str
    content_type: str = ""
    size: int = 0


def digest_of(body: bytes) -> str:
    """The identity of a picture: the same bytes always give the same digest."""
    return hashlib.sha256(body).hexdigest()


class ImageHost:
    """Uploads pictures to imgbb and remembers where they ended up."""

    def __init__(
        self,
        db: Any = None,
        *,
        api_key: str = "",
        api_url: str = DEFAULT_API_URL,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.db = db
        self.api_key = (api_key or "").strip()
        self.api_url = api_url or DEFAULT_API_URL
        self._transport = transport
        self._client: httpx.AsyncClient | None = None
        self.uploaded = 0
        self.failures = 0

    @property
    def enabled(self) -> bool:
        """True when there is a key to upload with."""
        return bool(self.api_key)

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()

    def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(20.0, connect=6.0),
                transport=self._transport,
            )
        return self._client

    # ------------------------------------------------------------------ storage
    async def lookup(self, digest: str) -> HostedImage | None:
        """The hosted address of a picture we have already uploaded."""
        if self.db is None or not digest:
            return None
        try:
            row = await self.db.read(
                lambda c: c.execute(
                    "SELECT url, content_type, bytes FROM hosted_image WHERE digest = %s",
                    (digest,),
                ).fetchone()
            )
        except Exception as exc:  # noqa: BLE001 - a lookup must never break a page
            log.warning("hosted image lookup failed", extra={"extra_fields": {"why": type(exc).__name__}})
            return None
        if not row:
            return None
        return HostedImage(url=row["url"], digest=digest, content_type=row["content_type"] or "", size=int(row["bytes"] or 0))

    async def remember(self, image: HostedImage) -> None:
        """Write the address down, so the picture is uploaded once."""
        if self.db is None:
            return
        try:
            await self.db.write(
                lambda c: c.execute(
                    "INSERT INTO hosted_image(digest, url, content_type, bytes, uploaded_at) "
                    "VALUES (%s,%s,%s,%s,%s) ON CONFLICT(digest) DO UPDATE SET "
                    "url = excluded.url, content_type = excluded.content_type, bytes = excluded.bytes",
                    (image.digest, image.url, image.content_type, image.size, int(time.time())),
                )
            )
        except Exception as exc:  # noqa: BLE001 - a lost note only costs one upload
            log.warning("hosted image not recorded", extra={"extra_fields": {"why": type(exc).__name__}})

    # ------------------------------------------------------------------ upload
    async def upload(self, body: bytes, content_type: str = "", name: str = "") -> HostedImage | None:
        """Put a picture on imgbb. Returns ``None`` when it could not be done.

        The picture is sent the way imgbb documents it: the bytes as base64 in
        the ``image`` field of a multipart form. The key travels in the body
        rather than in the address, so it cannot end up in a request log.
        """
        if not self.enabled or not body or len(body) > MAX_UPLOAD_BYTES:
            return None
        digest = digest_of(body)
        payload = base64.b64encode(body).decode("ascii")
        fields = {"key": self.api_key, "image": (None, payload, "text/plain")}
        if name:
            fields["name"] = (None, name, "text/plain")
        try:
            response = await self._http().post(self.api_url, files=fields, timeout=20.0)
        except Exception as exc:  # noqa: BLE001 - the host is an addition, never a requirement
            self.failures += 1
            log.warning("image upload failed", extra={"extra_fields": {"why": type(exc).__name__}})
            return None
        if response.status_code != 200:
            self.failures += 1
            log.warning("image upload refused", extra={"extra_fields": {"status": response.status_code}})
            return None
        try:
            data = response.json()
        except ValueError:
            self.failures += 1
            return None
        url = ""
        if isinstance(data, dict):
            payload_data = data.get("data")
            if isinstance(payload_data, dict):
                url = str(payload_data.get("url") or payload_data.get("display_url") or "")
        if not url.startswith("http"):
            self.failures += 1
            return None
        self.uploaded += 1
        return HostedImage(url=url, digest=digest, content_type=content_type, size=len(body))

    async def hosted_url(self, body: bytes, content_type: str = "", name: str = "") -> str | None:
        """The address of a picture on imgbb, uploading it the first time.

        The digest is the key: a cover that is already there is not uploaded
        again, and the answer survives a restart because it is in the database.
        """
        if not self.enabled or not body:
            return None
        digest = digest_of(body)
        known = await self.lookup(digest)
        if known is not None:
            return known.url
        image = await self.upload(body, content_type, name)
        if image is None:
            return None
        await self.remember(image)
        return image.url

    def diagnostics(self) -> dict[str, object]:
        return {
            "enabled": self.enabled,
            "uploaded": self.uploaded,
            "failures": self.failures,
            "cdn": DEFAULT_CDN_ORIGIN,
        }
