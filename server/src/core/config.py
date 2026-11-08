"""Typed application configuration, read from the environment once at import."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache


def env_str(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def env_list(name: str, default: tuple[str, ...] = ()) -> tuple[str, ...]:
    raw = os.environ.get(name, "")
    if not raw.strip():
        return default
    return tuple(item.strip() for item in raw.split(",") if item.strip())


def env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


#: Origins every deployment in this repo is reached from. Used when
#: ``ALLOWED_ORIGINS`` is unset, so a forgotten Space variable cannot make the web
#: client fail every catalogue request with ``forbidden_origin``.
DEFAULT_ALLOWED_ORIGINS: tuple[str, ...] = (
    "http://localhost:4321",
    "http://127.0.0.1:4321",
    "https://auralis-client.maxmudov8883.workers.dev",
    "https://ahmadjon09-fd33d.hf.space",
)


@dataclass(frozen=True)
class Settings:
    """Everything environment-specific in one immutable object."""

    version: str = "1.0.0"
    environment: str = "production"
    port: int = 7860

    # Auth / signing
    session_secret: str = ""
    session_ttl_seconds: int = 1800
    stream_token_ttl_seconds: int = 600
    turnstile_secret: str = ""
    turnstile_expected_hostname: str = ""
    require_session: bool = True

    # Network policy
    allowed_origins: tuple[str, ...] = ()
    enforce_origin: bool = True
    trust_proxy: bool = True

    # Rate limits (requests per minute)
    rate_session: int = 240
    rate_ip: int = 600
    rate_search: int = 60
    rate_recognize: int = 6
    rate_stream: int = 240

    # Audio pipeline
    audio_cache_dir: str = "/home/user/.cache/auralis-audio"
    # Hard ceiling for transcoded audio. 10 GB is ~60 h of 160 kb/s MP3, far more
    # than a listener gets through in the TTL window, so the cache is always a
    # working set rather than an archive.
    audio_cache_max_bytes: int = 10 * 1024**3
    # Files untouched for this long are dropped before the ceiling is consulted.
    audio_cache_ttl_seconds: int = 24 * 3600
    # Ranking half-life: how fast "recently played" fades relative to play count.
    audio_cache_half_life_hours: float = 6.0
    audio_bitrate: str = "160k"
    max_concurrent_resolves: int = 4
    max_concurrent_transcodes: int = 3
    stream_chunk_size: int = 64 * 1024
    # A reader that asks past the transcoded frontier waits at most this long
    # before the server returns whatever is available with a short Retry-After.
    stream_wait_seconds: float = 4.0
    # Catalogue filter: anything longer than this is a mix/set, not a track,
    # and is dropped from every list (search, charts, artist, related, …).
    # 0 (unknown duration from upstream) is always kept.
    max_track_duration_ms: int = 30 * 60 * 1000

    # Upstreams
    soundcloud_api_base: str = "https://api-v2.soundcloud.com"
    upstream_timeout_seconds: float = 20.0
    search_cache_ttl_seconds: int = 120
    track_cache_ttl_seconds: int = 1800
    related_cache_ttl_seconds: int = 600
    ytdlp_autoupdate_hours: int = 8

    # Lyrics + recognition
    lrclib_base: str = "https://lrclib.net"
    lrclib_user_agent: str = "Auralis/1.0 (+https://github.com/auralis; streaming player)"
    recognize_max_bytes: int = 3 * 1024 * 1024
    recognize_min_seconds: float = 2.0
    recognize_max_seconds: float = 15.0

    # Ops
    log_json: bool = True
    internal_metrics_token: str = ""
    blocklist_path: str = "blocklist.json"
    extra: dict[str, str] = field(default_factory=dict)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Read settings from the environment. Cached; call ``get_settings.cache_clear()`` in tests."""

    # Defaults cover the two deployments this repo ships with, so an empty
    # ALLOWED_ORIGINS on the Space cannot black-hole every request: the gate is
    # enforced, and enforcing against a localhost-only list is exactly how the
    # client ended up with "session 200, everything else 403". Localhost stays
    # listed for local dev, where the environment also relaxes the check.
    origins = env_list("ALLOWED_ORIGINS", DEFAULT_ALLOWED_ORIGINS)
    return Settings(
        version=env_str("APP_VERSION", "1.0.0"),
        environment=env_str("ENVIRONMENT", "production"),
        port=env_int("PORT", 7860),
        session_secret=env_str("SESSION_SECRET", ""),
        session_ttl_seconds=env_int("SESSION_TTL_SECONDS", 1800),
        stream_token_ttl_seconds=env_int("STREAM_TOKEN_TTL_SECONDS", 600),
        turnstile_secret=env_str("TURNSTILE_SECRET", ""),
        turnstile_expected_hostname=env_str("TURNSTILE_EXPECTED_HOSTNAME", ""),
        require_session=env_bool("REQUIRE_SESSION", True),
        allowed_origins=origins,
        enforce_origin=env_bool("ENFORCE_ORIGIN", True),
        trust_proxy=env_bool("TRUST_PROXY", True),
        rate_session=env_int("RATE_SESSION_PER_MIN", 240),
        rate_ip=env_int("RATE_IP_PER_MIN", 600),
        rate_search=env_int("RATE_SEARCH_PER_MIN", 60),
        rate_recognize=env_int("RATE_RECOGNIZE_PER_MIN", 6),
        rate_stream=env_int("RATE_STREAM_PER_MIN", 240),
        audio_cache_dir=env_str("AUDIO_CACHE_DIR", "/home/user/.cache/auralis-audio"),
        audio_cache_max_bytes=env_int("AUDIO_CACHE_MAX_BYTES", 10 * 1024**3),
        audio_cache_ttl_seconds=env_int("AUDIO_CACHE_TTL_SECONDS", 24 * 3600),
        audio_cache_half_life_hours=env_float("AUDIO_CACHE_HALF_LIFE_HOURS", 6.0),
        audio_bitrate=env_str("AUDIO_BITRATE", "160k"),
        max_concurrent_resolves=env_int("MAX_CONCURRENT_RESOLVES", 4),
        max_concurrent_transcodes=env_int("MAX_CONCURRENT_TRANSCODES", 3),
        stream_chunk_size=env_int("STREAM_CHUNK_SIZE", 64 * 1024),
        stream_wait_seconds=float(env_int("STREAM_WAIT_SECONDS", 4)),
        max_track_duration_ms=env_int("MAX_TRACK_DURATION_MS", 30 * 60 * 1000),
        upstream_timeout_seconds=float(env_int("UPSTREAM_TIMEOUT_SECONDS", 20)),
        ytdlp_autoupdate_hours=env_int("YTDLP_AUTOUPDATE_HOURS", 8),
        recognize_max_bytes=env_int("RECOGNIZE_MAX_BYTES", 3 * 1024 * 1024),
        internal_metrics_token=env_str("INTERNAL_METRICS_TOKEN", ""),
        blocklist_path=env_str("BLOCKLIST_PATH", "blocklist.json"),
    )
