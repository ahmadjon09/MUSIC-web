/** The API contract, mirrored. Kept in sync with server/src/models/schemas.py. */

export interface ArtistRef {
  id: string;
  username: string;
  permalink: string;
  avatar_url: string | null;
  verified: boolean;
}

export interface Artwork {
  small: string | null;
  medium: string | null;
  large: string | null;
  crop: string | null;
}

export interface Track {
  id: string;
  title: string;
  artist: ArtistRef;
  artwork: Artwork;
  duration_ms: number;
  genre: string | null;
  playable: boolean;
  playback_count: number;
  likes_count: number;
  reposts_count: number;
  comment_count: number;
  download_count: number;
  created_at: string | null;
  display_date: string | null;
  description: string;
  tags: string[];
  permalink_url: string;
  license: string | null;
  label: string | null;
  isrc: string | null;
  album: string | null;
  waveform_url: string | null;
  user_favorite: boolean;
}

export interface Artist {
  id: string;
  username: string;
  permalink: string;
  avatar_url: string | null;
  banner_url: string | null;
  bio: string;
  followers_count: number;
  followings_count: number;
  track_count: number;
  playlist_count: number;
  likes_count: number;
  reposts_count: number;
  verified: boolean;
  city: string | null;
  country_code: string | null;
  created_at: string | null;
  permalink_url: string;
}

export interface Playlist {
  id: string;
  title: string;
  artist: ArtistRef;
  artwork: string | null;
  track_count: number;
  duration_ms: number;
  created_at: string | null;
  description: string;
  genre: string | null;
  likes_count: number;
  reposts_count: number;
  is_album: boolean;
  permalink_url: string;
  tracks?: Track[] | null;
}

export interface TrackList {
  items: Track[];
  next_cursor: string | null;
  total?: number | null;
}

export interface ArtistList {
  items: Artist[];
  next_cursor: string | null;
  total?: number | null;
}

export interface PlaylistList {
  items: Playlist[];
  next_cursor: string | null;
  total?: number | null;
}

export interface LyricLine {
  t: number | null;
  text: string;
}

export interface Lyrics {
  type: 'synced' | 'plain' | 'none';
  lines: LyricLine[];
  source: string;
  plain: string | null;
  instrumental: boolean;
}

export interface StreamTicket {
  track_id: string;
  stream_url: string;
  expires_at: number;
  duration_ms: number;
  format: string;
  prefetch_url: string | null;
}

export interface Session {
  token: string;
  expires_at: number;
  verified: boolean;
  ttl: number;
}

export interface RecognitionResult {
  title: string;
  artist: string | null;
  cover_url: string | null;
  background_url: string | null;
  shazam_url: string | null;
  key: string | null;
  album: string | null;
  released: string | null;
  genre: string | null;
}

export interface RecognitionResponse {
  matched: boolean;
  elapsed_ms: number;
  result: RecognitionResult | null;
  soundcloud_matches: Track[];
}

/** Last observed upstream outcome, reported by the API on /healthz. */
export interface SoundCloudDiagnostics {
  client_id_cached?: boolean;
  last_status?: number | null;
  last_error?: string | null;
  last_ok_age_s?: number | null;
  available?: boolean;
}

export interface Health {
  status: 'ok' | 'degraded';
  version: string;
  environment: string;
  ytdlp_version: string;
  uptime_seconds: number;
  audio_cache: {
    tracks_cached: number;
    tracks_transcoding: number;
    bytes_cached: number;
    max_bytes: number;
    disk_free: number;
  };
  upstream?: { soundcloud?: SoundCloudDiagnostics };
}

/** Result of GET /api/v1/diagnostics/catalog. */
export interface CatalogDiagnostics {
  ok: boolean;
  checked_at: number;
  ytdlp_version: string;
  upstream: SoundCloudDiagnostics;
  checks: Record<string, { ok: boolean; items?: number; ms: number; error?: string }>;
  verdict: string;
}

export interface Genre {
  slug: string;
  name: string;
  blurb: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export interface PlaylistLocal {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface QueueOrigin {
  /** Where the queue came from, so the header can say "Playing from Search". */
  label: string;
  href?: string;
}

/** One line of the public status page (mirrors StatusCheck in the API). */
export interface ServiceCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** What /api/v1/status returns. Deliberately free of hosts, paths and secrets. */
export interface ServiceStatus {
  status: 'ok' | 'degraded';
  version: string;
  uptime_seconds: number;
  uptime_human: string;
  window: {
    window_seconds: number;
    samples: number;
    healthy: number;
    uptime_percent: number | null;
  };
  checks: ServiceCheck[];
  checked_at: string;
}
