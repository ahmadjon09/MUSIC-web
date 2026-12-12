"""Pydantic response models — the published contract (see docs/API.md)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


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
    #: The rung the URL plays: ``low`` while only the fast copy exists, ``high`` once
    #: it does. ``quality_ready`` says whether the rung the listener asked for was
    #: the one handed back, so the player can tell "high for now" from "high later".
    quality: str = "low"
    quality_ready: bool = True
    download_url: str | None = None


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
    key: str | None = None
    album: str | None = None
    released: str | None = None
    genre: str | None = None


class RecognitionResponse(BaseModel):
    """A recognised clip: the identified song, the best playable match for it, and
    at least five more relevant tracks to show beneath it."""

    matched: bool
    elapsed_ms: int = 0
    result: RecognitionResult | None = None
    primary: Track | None = None
    matches: list[Track] = Field(default_factory=list)


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    version: str
    environment: str
    engine_version: str
    uptime_seconds: float
    audio_cache: dict[str, object]
    upstream: dict[str, object] = Field(default_factory=dict)


class PasswordConfirm(BaseModel):
    """Re-enter the password to do something that cannot be undone (delete the account)."""

    model_config = ConfigDict(extra="forbid")

    password: str = Field(min_length=1, max_length=256)


class Credentials(BaseModel):
    """Email and password: the only way in. No phone number, no social sign-in.

    Unknown fields are rejected rather than ignored, so nothing else can be
    smuggled into an account (a ``phone`` or ``provider`` key is a 400)."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(max_length=254)
    password: str = Field(max_length=128)


class Registration(Credentials):
    display_name: str | None = Field(default=None, min_length=1, max_length=64)
    terms_accepted: bool | None = None


class RegistrationV2(Registration):
    display_name: str = Field(min_length=1, max_length=64)
    terms_accepted: Literal[True]


class DocumentPatch(BaseModel):
    changes: dict[str, Any] = Field(default_factory=dict, max_length=300)


class ProfileUpdate(BaseModel):
    """Editable profile fields. Unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, max_length=64)
    avatar_seed: str | None = Field(default=None, max_length=64)


class AccountUser(BaseModel):
    role: Literal["user", "admin"] = "user"
    id: str
    email: str
    display_name: str
    avatar_url: str
    #: True once the listener uploaded a photo; ``avatar_url`` then points at it.
    has_photo: bool = False
    #: ``photo`` or ``generated``: which of the two ``avatar_url`` is right now.
    avatar_style: str = "generated"
    created_at: int


class PhotoUpdate(BaseModel):
    """The crop the browser framed, as fractions of the uploaded image.

    Sent as a multipart form next to the file. Optional: without them the whole
    (square-cropped) photo is used.
    """

    model_config = ConfigDict(extra="forbid")

    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    side: float | None = Field(default=None, gt=0, le=1)


class AuthResponse(BaseModel):
    token: str
    expires_at: int
    user: AccountUser


class LibraryStats(BaseModel):
    plays: int = 0
    listened_minutes: int = 0
    likes: int = 0


class LibraryEntry(BaseModel):
    id: str
    at: int
    listened_ms: int = 0


class SearchTerm(BaseModel):
    q: str
    count: int = 1


class AccountLibrary(BaseModel):
    likes: list[LibraryEntry] = Field(default_factory=list)
    history: list[LibraryEntry] = Field(default_factory=list)
    searches: list[SearchTerm] = Field(default_factory=list)
    stats: LibraryStats = Field(default_factory=LibraryStats)


class MeResponse(BaseModel):
    user: AccountUser
    library: AccountLibrary


class EventBatch(BaseModel):
    events: list[dict] = Field(default_factory=list, max_length=100)


class SyncSnapshot(BaseModel):
    likes: list[dict] = Field(default_factory=list, max_length=2000)
    history: list[dict] = Field(default_factory=list, max_length=500)
    searches: list[str] = Field(default_factory=list, max_length=100)
