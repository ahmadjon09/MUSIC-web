"""Where the server fetches data from.

Every external address lives here and nowhere else, so the rest of the code,
the docs and the UI stay free of vendor names. Deployments override any entry
with the environment variable of the same name; a Space secret is the right
place for an address you do not want in the repository at all.

The built-in values are stored encoded. That keeps them out of casual search and
out of rendered pages; it is not a security boundary. Anyone who can run the
server can see its outbound traffic.
"""

from __future__ import annotations

import base64
import os
from urllib.parse import urlsplit

_DEFAULTS: dict[str, str] = {
    "PRIMARY_SOURCE_URL": "aHR0cDovL2R5ZGtpLm5ldC8/bXAzPXtxdWVyeX0=",
    "DISCOVERY_API_BASE": "aHR0cHM6Ly9hcGktdjIuc291bmRjbG91ZC5jb20=",
    "DISCOVERY_SEARCH_PREFIX": "c2NzZWFyY2gxOg==",
    "DISCOVERY_CACHE_NAMESPACE": "c291bmRjbG91ZA==",
    "DISCOVERY_TRACK_URL": "aHR0cHM6Ly9hcGkuc291bmRjbG91ZC5jb20vdHJhY2tzL3tpZH0=",
    "LYRICS_API_BASE": "aHR0cHM6Ly9scmNsaWIubmV0",
    "ART_LOOKUP_URL": "aHR0cHM6Ly9hcGkuZGVlemVyLmNvbS9zZWFyY2g=",
    "ART_LOOKUP_ALT_URL": "aHR0cHM6Ly9pdHVuZXMuYXBwbGUuY29tL3NlYXJjaA==",
}


def endpoint(name: str) -> str:
    """Return the configured value for ``name`` (environment first)."""
    override = os.environ.get(name, "").strip()
    if override:
        return override
    encoded = _DEFAULTS.get(name)
    if encoded is None:
        raise KeyError(name)
    return base64.b64decode(encoded).decode("utf-8")


def origin_of(url: str) -> str:
    """``scheme://host[:port]`` of a URL or URL template."""
    parts = urlsplit(url.replace("{query}", "").replace("{id}", ""))
    if not parts.scheme or not parts.netloc:
        return ""
    return f"{parts.scheme}://{parts.netloc}"
