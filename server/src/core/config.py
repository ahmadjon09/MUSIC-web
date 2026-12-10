"""Typed application configuration, read from the environment once at import."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache

from .endpoints import endpoint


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
    # The web app's dev server (5173) and its production preview (4173).
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "https://auralis-client.maxmudov8883.workers.dev",
    "https://auralis-client.pages.dev",
    "https://*.auralis-client.pages.dev",
    "https://auralis.vebox.uz",
    "https://ahmadjon09-jdsa8d.hf.space",
    # KYUM primary domain & preview origins.
    "https://kyum.uz",
    "https://www.kyum.uz",
    "https://kyum.vebox.uz",
    "https://*.kyum.pages.dev",
    "https://kyum-client.pages.dev",
    "https://*.kyum-client.pages.dev",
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

    # Optional second server in front of the audio bytes (streamer/). When
    # set and healthy, ``resolve`` issues stream URLs on it; every failure falls
    # back to this process, which keeps serving /stream either way.
    streamer_base_url: str = ""
    streamer_public_url: str = ""
    # Cross-Space HTTPS checks include DNS, TLS handshake and proxy routing;
    # 350 ms timed out on cold connections, leaving the second server marked down.
    streamer_timeout_seconds: float = 3.0
    streamer_recheck_seconds: float = 30.0

    # Rate limits (requests per minute). Sized for ~100+ concurrent listeners;
    # tune down via env on small/free instances if needed.
    rate_session: int = 600
    rate_ip: int = 2000
    rate_search: int = 120
    rate_recognize: int = 12
    rate_stream: int = 600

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
    max_concurrent_resolves: int = 12
    max_concurrent_transcodes: int = 6
    stream_chunk_size: int = 256 * 1024
    # A reader that asks past the transcoded frontier waits at most this long
    # before the server returns whatever is available with a short Retry-After.
    stream_wait_seconds: float = 8.0
    # Catalogue filter: anything longer than this is a mix/set, not a track,
    # and is dropped from every list (search, charts, artist, related, …).
    # 0 (unknown duration from upstream) is always kept.
    max_track_duration_ms: int = 30 * 60 * 1000

    # Upstreams (addresses come from core/endpoints.py)
    discovery_api_base: str = ""
    upstream_timeout_seconds: float = 20.0
    search_cache_ttl_seconds: int = 300
    track_cache_ttl_seconds: int = 1800
    related_cache_ttl_seconds: int = 600
    extractor_autoupdate_hours: int = 8

    # Lyrics + recognition
    lyrics_api_base: str = ""
    lyrics_user_agent: str = "KYUM/1.0 (streaming player)"
    recognize_max_bytes: int = 3 * 1024 * 1024
    recognize_concurrency: int = 8
    recognize_min_seconds: float = 2.0
    recognize_max_seconds: float = 15.0

    # Primary catalogue source: scraped listing pages, direct audio files.
    primary_source_url: str = ""
    primary_proxies: tuple[str, ...] = ()
    primary_timeout_seconds: float = 12.0
    primary_min_interval_ms: int = 60
    primary_concurrency: int = 12
    primary_cache_ttl_seconds: int = 600
    # Stale listings are served this long when a refresh fails (stale-if-error).
    primary_stale_seconds: int = 24 * 3600
    primary_max_html_bytes: int = 1_500_000
    max_concurrent_downloads: int = 128

    # Storage. ``database_url`` uses Neon/PostgreSQL (required in production; no local SQLite).
    data_dir: str = ""
    db_path: str = ""
    database_url: str = ""
    database_pool_min: int = 2
    database_pool_max: int = 20

    # Image hosting (imgbb.com) for uploaded profile photos, playlist covers and DM images.
    imgbb_api_key: str = ""
    imgbb_api_url: str = "https://api.imgbb.com/1/upload"
    imgbb_timeout_seconds: float = 15.0

    # One-time first-admin setup. Keep the token in the host's secret store and remove it after use.
    admin_bootstrap_email: str = ""
    admin_bootstrap_token: str = ""
    admin_auto_create: bool = True
    admin_auto_email: str = ""
    admin_auto_password: str = ""

    # Accounts
    auth_token_ttl_days: int = 30
    rate_auth: int = 12
    auth_lockout_failures: int = 5
    auth_lockout_seconds: int = 900

    # Status monitoring
    status_enabled: bool = True
    status_probe_interval_seconds: int = 60
    status_retention_days: int = 90

    # Ops
    log_json: bool = True
    internal_metrics_token: str = ""
    blocklist_path: str = "blocklist.json"
    extra: dict[str, str] = field(default_factory=dict)

    @property
    def database_path(self) -> str:
        """The SQLite file. ``:memory:`` is honoured for tests."""
        if self.db_path:
            return self.db_path
        return os.path.join(self.data_dir or os.path.expanduser("~/.local/share/auralis"), "auralis.db")


def resolve_data_dir() -> str:
    """Where the database lives.

    ``DATA_DIR`` wins. Otherwise ``/data`` when it exists and is writable (the
    mount point of Hugging Face persistent storage), else a per-user directory.
    On a Space *without* persistent storage the per-user directory is wiped on
    every restart, so accounts and status history reset with it.
    """
    explicit = env_str("DATA_DIR", "")
    if explicit:
        return explicit
    if os.path.isdir("/data") and os.access("/data", os.W_OK):
        return "/data"
    return os.path.expanduser("~/.local/share/auralis")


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
        streamer_base_url=(
            env_str("STREAMER_BASE_URL", "") or "https://johny7d-auralis2rustedit.hf.space"
        ).rstrip("/"),
        streamer_public_url=(
            env_str("STREAMER_PUBLIC_URL", "") or "https://dns.vebox.uz"
        ).rstrip("/"),
        streamer_timeout_seconds=env_float("STREAMER_TIMEOUT_SECONDS", 3.0),
        streamer_recheck_seconds=env_float("STREAMER_RECHECK_SECONDS", 30.0),
        rate_session=env_int("RATE_SESSION_PER_MIN", 600),
        rate_ip=env_int("RATE_IP_PER_MIN", 2000),
        rate_search=env_int("RATE_SEARCH_PER_MIN", 120),
        rate_recognize=env_int("RATE_RECOGNIZE_PER_MIN", 12),
        rate_stream=env_int("RATE_STREAM_PER_MIN", 600),
        audio_cache_dir=env_str("AUDIO_CACHE_DIR", "/home/user/.cache/auralis-audio"),
        audio_cache_max_bytes=env_int("AUDIO_CACHE_MAX_BYTES", 10 * 1024**3),
        audio_cache_ttl_seconds=env_int("AUDIO_CACHE_TTL_SECONDS", 24 * 3600),
        audio_cache_half_life_hours=env_float("AUDIO_CACHE_HALF_LIFE_HOURS", 6.0),
        discovery_api_base=endpoint("DISCOVERY_API_BASE"),
        lyrics_api_base=endpoint("LYRICS_API_BASE"),
        primary_source_url=endpoint("PRIMARY_SOURCE_URL"),
        primary_proxies=env_list("PRIMARY_SOURCE_PROXIES"),
        primary_timeout_seconds=env_float("PRIMARY_SOURCE_TIMEOUT_SECONDS", 12.0),
        primary_min_interval_ms=env_int("PRIMARY_SOURCE_MIN_INTERVAL_MS", 60),
        primary_concurrency=env_int("PRIMARY_SOURCE_CONCURRENCY", 12),
        primary_cache_ttl_seconds=env_int("PRIMARY_SOURCE_CACHE_TTL_SECONDS", 600),
        primary_stale_seconds=env_int("PRIMARY_SOURCE_STALE_SECONDS", 24 * 3600),
        max_concurrent_downloads=env_int("MAX_CONCURRENT_DOWNLOADS", 128),
        data_dir=resolve_data_dir(),
        db_path=env_str("DATABASE_PATH", ""),
        database_url=(
            env_str("DB_URL", "")
            or env_str("DATABASE_URL", "")
            or env_str("POSTGRES_URL", "")
            or env_str("NEON_DATABASE_URL", "")
        ),
        database_pool_min=max(1, env_int("DATABASE_POOL_MIN", 2)),
        database_pool_max=max(2, env_int("DATABASE_POOL_MAX", 20)),
        imgbb_api_key=env_str("IMGBB_API_KEY", "") or env_str("IMGBB_KEY", ""),
        imgbb_api_url=env_str("IMGBB_API_URL", "https://api.imgbb.com/1/upload"),
        imgbb_timeout_seconds=env_float("IMGBB_TIMEOUT_SECONDS", 15.0),
        admin_bootstrap_email=env_str("ADMIN_BOOTSTRAP_EMAIL", "").lower(),
        admin_bootstrap_token=env_str("ADMIN_BOOTSTRAP_TOKEN", ""),
        admin_auto_create=env_bool("ADMIN_AUTO_CREATE", True),
        admin_auto_email=env_str("ADMIN_AUTO_EMAIL", "").lower(),
        admin_auto_password=env_str("ADMIN_AUTO_PASSWORD", ""),
        auth_token_ttl_days=env_int("AUTH_TOKEN_TTL_DAYS", 30),
        rate_auth=env_int("RATE_AUTH_PER_MIN", 12),
        status_enabled=env_bool("STATUS_ENABLED", True),
        status_probe_interval_seconds=env_int("STATUS_PROBE_INTERVAL_SECONDS", 60),
        status_retention_days=env_int("STATUS_RETENTION_DAYS", 90),
        audio_bitrate=env_str("AUDIO_BITRATE", "160k"),
        max_concurrent_resolves=env_int("MAX_CONCURRENT_RESOLVES", 24),
        max_concurrent_transcodes=env_int("MAX_CONCURRENT_TRANSCODES", 6),
        stream_chunk_size=env_int("STREAM_CHUNK_SIZE", 256 * 1024),
        stream_wait_seconds=float(env_int("STREAM_WAIT_SECONDS", 8)),
        max_track_duration_ms=env_int("MAX_TRACK_DURATION_MS", 30 * 60 * 1000),
        upstream_timeout_seconds=float(env_int("UPSTREAM_TIMEOUT_SECONDS", 20)),
        extractor_autoupdate_hours=env_int("EXTRACTOR_AUTOUPDATE_HOURS", 8),
        recognize_max_bytes=env_int("RECOGNIZE_MAX_BYTES", 3 * 1024 * 1024),
        recognize_concurrency=env_int("RECOGNIZE_CONCURRENCY", 8),
        internal_metrics_token=env_str("INTERNAL_METRICS_TOKEN", ""),
        blocklist_path=env_str("BLOCKLIST_PATH", "blocklist.json"),
    )
