"""imgbb.com image hosting integration for uploaded profile photos, playlist covers and DM media."""

from __future__ import annotations

import base64
import logging
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from ..core.config import Settings, get_settings

log = logging.getLogger("auralis.imgbb")

ALLOWED_IMAGE_HOSTS = ("ibb.co", "imgbb.com")


@dataclass(frozen=True, slots=True)
class ImgBBImage:
    id: str
    url: str
    display_url: str
    thumb_url: str
    medium_url: str
    delete_url: str


def is_imgbb_url(value: str | None) -> bool:
    if not value or not isinstance(value, str):
        return False
    try:
        parts = urlsplit(value.strip())
    except ValueError:
        return False
    if parts.scheme.lower() != "https" or not parts.hostname:
        return False
    host = parts.hostname.lower().rstrip(".")
    return any(host == root or host.endswith(f".{root}") for root in ALLOWED_IMAGE_HOSTS)


class ImgBBService:
    """Async client for uploading images to imgbb.com."""

    def __init__(
        self,
        settings: Settings | None = None,
        *,
        api_key: str | None = None,
        api_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.api_key = (api_key if api_key is not None else self.settings.imgbb_api_key).strip()
        self.api_url = (api_url if api_url is not None else self.settings.imgbb_api_url).strip() or "https://api.imgbb.com/1/upload"
        self._transport = transport
        self._client: httpx.AsyncClient | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.api_key)

    def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(self.settings.imgbb_timeout_seconds, connect=5.0),
                limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
                transport=self._transport,
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()

    async def upload(
        self,
        data: bytes,
        *,
        name: str | None = None,
        expiration: int | None = None,
    ) -> ImgBBImage | None:
        """Upload raw image bytes to imgbb.com; returns ``None`` if disabled or failed."""
        if not self.enabled or not data:
            return None
        payload: dict[str, str] = {
            "key": self.api_key,
            "image": base64.b64encode(data).decode("ascii"),
        }
        if name:
            safe_name = "".join(ch for ch in name if ch.isalnum() or ch in "._-")[:64]
            if safe_name:
                payload["name"] = safe_name
        if expiration is not None and expiration >= 60:
            payload["expiration"] = str(min(15552000, int(expiration)))

        try:
            response = await self._http().post(self.api_url, data=payload)
        except httpx.HTTPError as exc:
            log.warning("imgbb upload transport error", extra={"extra_fields": {"err": type(exc).__name__}})
            return None

        if response.status_code != 200:
            log.warning("imgbb upload rejected", extra={"extra_fields": {"status": response.status_code}})
            return None

        try:
            body = response.json()
        except ValueError:
            log.warning("imgbb upload returned invalid json")
            return None

        if not isinstance(body, dict) or not body.get("success"):
            log.warning("imgbb upload unsuccessful")
            return None

        info: dict[str, Any] = body.get("data") or {}
        url = str(info.get("url") or info.get("display_url") or "").strip()
        if not is_imgbb_url(url):
            log.warning("imgbb returned unexpected image url")
            return None
        display_url = str(info.get("display_url") or url).strip()
        thumb_url = str(((info.get("thumb") or {}).get("url")) or display_url).strip()
        medium_url = str(((info.get("medium") or {}).get("url")) or display_url).strip()
        delete_url = str(info.get("delete_url") or "").strip()
        return ImgBBImage(
            id=str(info.get("id") or ""),
            url=url,
            display_url=display_url if is_imgbb_url(display_url) else url,
            thumb_url=thumb_url if is_imgbb_url(thumb_url) else url,
            medium_url=medium_url if is_imgbb_url(medium_url) else url,
            delete_url=delete_url if is_imgbb_url(delete_url) else "",
        )
