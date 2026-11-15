"""The third-party libraries the server leans on, behind neutral names.

This is the only module that names them. Everywhere else asks for "the extractor" or
"a fingerprint client", so the rest of the code (and its comments, logs and errors) can
stay free of the names of what sits behind the product, and swapping a library means
editing this file and ``requirements.txt`` and nothing else.

Imports happen on first use: the extractor is heavy to load, and a test environment
without it should skip what needs it instead of failing to import the application.
"""

from __future__ import annotations

from typing import Any

#: The distribution name as the package index knows it (used to check for and install updates).
EXTRACTOR_PACKAGE = "yt-dlp"


def extractor() -> Any:
    """The media-extraction module."""
    import yt_dlp

    return yt_dlp


def extractor_version() -> str:
    """The installed extractor's version, or ``"unknown"`` when it is missing."""
    try:
        return str(extractor().version.__version__)
    except Exception:  # noqa: BLE001 - absent or broken: the caller just wants a label
        return "unknown"


def fingerprint_client() -> Any:
    """A new audio-fingerprint client (one per recognition: it holds a connection)."""
    from shazamio import Shazam

    return Shazam()
