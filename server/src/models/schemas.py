"""Pydantic response models — the published contract (see docs/API.md)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class ArtistRef(BaseModel):
    id: str
    username: str
    permalink: str = ""
    avatar_url: str | None = None
    verified: bool = False


class Artwork(BaseModel):
    small: str | None = None
    medium: str | None = None
    large: str | None = None
    crop: str | None = None


class Track(BaseModel):
    id: str
    title: str
    artist: ArtistRef
    artwork: Artwork = Field(default_factory=Artwork)
    duration_ms: int = 0
    genre: str | None = None
    playable: bool = True
    playback_count: int = 0
    likes_count: int = 0
    reposts_count: int = 0
    comment_count: int = 0
    download_count: int = 0
    created_at: str | None = None
    display_date: str | None = None
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    permalink_url: str = ""
    license: str | None = None
    label: str | None = None
    isrc: str | None = None
    album: str | None = None
    waveform_url: str | None = None
    user_favorite: bool = False


class TrackPage(BaseModel):
    track: Track
    lyrics_available: bool = False
    related_prefetched: int = 0


class Artist(BaseModel):
    id: str
    username: str
    permalink: str = ""
    avatar_url: str | None = None
    banner_url: str | None = None
    bio: str = ""
    followers_count: int = 0
    followings_count: int = 0
    track_count: int = 0
    playlist_count: int = 0
    likes_count: int = 0
    reposts_count: int = 0
    verified: bool = False
    city: str | None = None
    country_code: str | None = None
    created_at: str | None = None
    permalink_url: str = ""


class Playlist(BaseModel):
    id: str
    title: str
    artist: ArtistRef
    artwork: str | None = None
    track_count: int = 0
    duration_ms: int = 0
    created_at: str | None = None
    description: str = ""
    genre: str | None = None
    likes_count: int = 0
    reposts_count: int = 0
    is_album: bool = False
    permalink_url: str = ""
    tracks: list[Track] | None = None


class LyricLine(BaseModel):
    t: float | None = None
    text: str


class Lyrics(BaseModel):
    type: Literal["synced", "plain", "none"]
    lines: list[LyricLine] = Field(default_factory=list)
    source: str = "none"
    plain: str | None = None
    instrumental: bool = False


class TrackList(BaseModel):
    items: list[Track]
    next_cursor: str | None = None
    total: int | None = None


class ArtistList(BaseModel):
    items: list[Artist]
    next_cursor: str | None = None
    total: int | None = None


class PlaylistList(BaseModel):
    items: list[Playlist]
    next_cursor: str | None = None
    total: int | None = None


class StreamTicket(BaseModel):
    """Everything the client needs to play a track, issued together."""

    track_id: str
    stream_url: str
    expires_at: int
    duration_ms: int
    format: str = "audio/mpeg"
    prefetch_url: str | None = None


class SessionResponse(BaseModel):
    token: str
    expires_at: int
    verified: bool
    ttl: int


class RecognitionResult(BaseModel):
    title: str
    artist: str | None = None
    cover_url: str | None = None
    background_url: str | None = None
    shazam_url: str | None = None
    key: str | None = None
    album: str | None = None
    released: str | None = None
    genre: str | None = None


class RecognitionResponse(BaseModel):
    matched: bool
    elapsed_ms: int = 0
    result: RecognitionResult | None = None
    soundcloud_matches: list[Track] = Field(default_factory=list)


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    version: str
    environment: str
    ytdlp_version: str
    uptime_seconds: float
    audio_cache: dict[str, object]
    upstream: dict[str, object] = Field(default_factory=dict)


class StatusCheck(BaseModel):
    """One line of the public status page. No hosts, paths or versions."""

    name: str
    ok: bool
    detail: str


class StatusResponse(BaseModel):
    status: Literal["ok", "degraded"]
    version: str
    uptime_seconds: float
    uptime_human: str
    window: dict[str, object]
    checks: list[StatusCheck] = Field(default_factory=list)
    checked_at: str
