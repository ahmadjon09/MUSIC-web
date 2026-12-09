"""Everything read from the environment, once, at startup."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

# The catalogue API's public address; ORIGIN_BASE overrides it.
DEFAULT_ORIGIN = "https://ahmadjon09-jdsa8d.hf.space"


def _env_str(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _default_cache_dir() -> Path:
    # /data when the Space offers it (persistent storage attached), the
    # working directory otherwise — same rule the API uses for DATA_DIR.
    if os.path.isdir("/data") and os.access("/data", os.W_OK):
        return Path("/data/cache")
    return Path("stream-cache")


@dataclass(frozen=True)
class Settings:
    port: int = 7860
    session_secret: str = ""
    origin_base: str = DEFAULT_ORIGIN
    cache_dir: Path = Path("stream-cache")
    cache_max_bytes: int = 2_000_000_000
    cache_ttl_seconds: int = 604_800
    max_fill_bytes: int = 94_371_840
    fill_concurrency: int = 4
    connect_timeout_ms: int = 5_000

    @classmethod
    def from_env(cls) -> Settings:
        session_secret = _env_str("SESSION_SECRET")
        if not session_secret:
            raise SystemExit(
                "SESSION_SECRET is not set: stream links cannot be verified without it"
            )
        return cls(
            port=_env_int("PORT", 7860),
            session_secret=session_secret,
            origin_base=_env_str("ORIGIN_BASE", DEFAULT_ORIGIN).rstrip("/"),
            cache_dir=Path(_env_str("STREAMER_CACHE_DIR", str(_default_cache_dir()))),
            cache_max_bytes=_env_int("STREAMER_CACHE_BYTES", 2_000_000_000),
            cache_ttl_seconds=max(60, _env_int("STREAMER_CACHE_TTL_SECONDS", 604_800)),
            max_fill_bytes=_env_int("STREAMER_MAX_FILL_BYTES", 94_371_840),
            fill_concurrency=max(1, _env_int("STREAMER_FILL_CONCURRENCY", 4)),
            connect_timeout_ms=_env_int("STREAMER_CONNECT_TIMEOUT_MS", 5_000),
        )
