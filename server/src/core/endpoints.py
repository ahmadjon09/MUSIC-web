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
import re
from urllib.parse import urlsplit

_DEFAULTS: dict[str, str] = {
    "PUBLIC_AUDIO_SEARCH": "aHR0cHM6Ly9hcmNoaXZlLm9yZy9hZHZhbmNlZHNlYXJjaC5waHA=",
    "PUBLIC_AUDIO_ITEM": "aHR0cHM6Ly9hcmNoaXZlLm9yZy9kZXRhaWxzL3tpZH0=",
    "PRIMARY_SOURCE_URL": "aHR0cHM6Ly91em1wMy5uZXQvc2VhcmNoP3E9e3F1ZXJ5fQ==",
    "DISCOVERY_API_BASE": "aHR0cHM6Ly9hcGktdjIuc291bmRjbG91ZC5jb20=",
    "DISCOVERY_SEARCH_PREFIX": "c2NzZWFyY2gxOg==",
    "DISCOVERY_CACHE_NAMESPACE": "c291bmRjbG91ZA==",
    "DISCOVERY_TRACK_URL": "aHR0cHM6Ly9hcGkuc291bmRjbG91ZC5jb20vdHJhY2tzL3tpZH0=",
    "LYRICS_API_BASE": "aHR0cHM6Ly9scmNsaWIubmV0",
    # The edge database's management API. It is not a catalogue source and its name is
    # not a product secret, so it is listed here unmasked (see `redaction_terms`).
    "D1_API_URL": "aHR0cHM6Ly9hcGkuY2xvdWRmbGFyZS5jb20vY2xpZW50L3Y0",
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


# Words that name no one: labels of a hostname that are not worth masking.
_GENERIC_LABELS = frozenset(
    {"http", "https", "www", "api", "cdn", "media", "static", "data", "image", "images", "files",
     "search", "stream", "audio", "track", "tracks", "client", "app", "web", "site", "text", "json"}
)
_WORD = re.compile(r"[a-z][a-z0-9]{3,}")


#: Entries that are infrastructure of this project rather than a catalogue behind it.
#: Redacting their names would hide the operator's own tooling from the operator's logs.
_SELF_HOSTED = frozenset({"D1_API_URL"})


def redaction_terms() -> frozenset[str]:
    """Lower-case words that identify a configured source, derived from the table.

    Logs and tracebacks that come from third-party code can name a source in free
    text (an extractor's tag, a module path, a host). Rather than hard-coding those
    names somewhere else, take them from the addresses this module already holds:
    every host label and every bare word, built-in values and overrides alike.
    """
    words: set[str] = set()
    for name, encoded in _DEFAULTS.items():
        if name in _SELF_HOSTED:
            continue
        for value in (base64.b64decode(encoded).decode("utf-8"), os.environ.get(name, "")):
            host = urlsplit(value.replace("{query}", "").replace("{id}", "")).hostname or ""
            text = host if host else value
            for word in _WORD.findall(text.lower().replace("-", " ").replace(".", " ")):
                if word not in _GENERIC_LABELS:
                    words.add(word)
    return frozenset(words)
