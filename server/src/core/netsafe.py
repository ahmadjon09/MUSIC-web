"""Outbound-request safety: refuse addresses that point back into our network.

Several URLs we fetch come out of parsed third-party pages (audio files, cover
images). A hostile or hijacked page could name ``http://127.0.0.1:7860/...`` or a
cloud metadata address and have this server fetch it for them. Every such URL is
checked here first: http(s) only, and every address the host resolves to must be
public.

The check resolves the name itself, so a DNS answer that changes between this
call and the connection is not covered. That window is narrow, and closing it
needs a custom connector; it is noted in docs/DECISIONS.md.
"""

from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urlsplit

from .errors import UpstreamError


class UnsafeUrl(UpstreamError):
    code = "unsafe_url"


def _is_public(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address.split("%")[0])
    except ValueError:
        return False
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def check_url_syntax(url: str) -> tuple[str, int]:
    """Return ``(host, port)`` for an http(s) URL or raise ``UnsafeUrl``."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise UnsafeUrl("Only http and https addresses can be fetched.")
    if parts.username or parts.password:
        raise UnsafeUrl("Addresses with credentials are not allowed.")
    port = parts.port or (443 if parts.scheme == "https" else 80)
    return parts.hostname, port


async def assert_public_url(url: str) -> None:
    host, port = check_url_syntax(url)
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        if not _is_public(str(literal)):
            raise UnsafeUrl("That address is not reachable from here.")
        return
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise UnsafeUrl("That host could not be resolved.") from exc
    addresses = {info[4][0] for info in infos}
    if not addresses or not all(_is_public(address) for address in addresses):
        raise UnsafeUrl("That address is not reachable from here.")
