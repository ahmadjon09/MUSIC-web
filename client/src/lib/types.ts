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
  /** The audio rung this ticket actually points at (`high` only once it exists). */
  quality: 'low' | 'high';
  /** False while the high copy is still being encoded for a later resolve. */
  quality_ready: boolean;
  /** Signed path for the whole file, served as an attachment. */
  download_url: string;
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
  /** A path on the API (signed), never an address of the recognition service. */
  cover_url: string | null;
  background_url: string | null;
  key: string | null;
  album: string | null;
  released: string | null;
  genre: string | null;
}

/**
 * What the recognizer found: the song itself, the best playable copy of it
 * (`primary`), and at least five more relevant tracks to show beneath it.
 */
export interface RecognitionResponse {
  matched: boolean;
  elapsed_ms: number;
  result: RecognitionResult | null;
  primary: Track | null;
  matches: Track[];
}

/** What /healthz may say about the catalogue: a state and a short code, nothing more. */
export interface CatalogueHealth {
  available?: boolean;
  last_error?: string | null;
  last_ok_age_s?: number | null;
  primary?: {
    enabled: boolean;
    layout: string | null;
    breaker: string | null;
    last_error?: string | null;
  };
}

export interface Health {
  status: 'ok' | 'degraded';
  version: string;
  environment: string;
  engine_version: string;
  uptime_seconds: number;
  audio_cache: {
    tracks_cached: number;
    tracks_transcoding: number;
    bytes_cached: number;
    max_bytes: number;
    disk_free: number;
  };
  upstream?: { catalogue?: CatalogueHealth };
}

/** Result of GET /api/v1/diagnostics/catalog (operators; counts and codes only). */
export interface CatalogDiagnostics {
  ok: boolean;
  checked_at: number;
  engine_version: string;
  upstream: { catalogue?: CatalogueHealth };
  checks: Record<string, { ok: boolean; items?: number; ms: number; code?: string }>;
  verdict: string;
}

/* ------------------------------------------------------------------ accounts */

export interface AccountUser {
  role?: 'user' | 'admin';
  id: string;
  email: string;
  /** The part of the email before the `@` (and before any `+tag`). */
  display_name: string;
  /** The uploaded photo when there is one, else a generated vector avatar on the API. */
  avatar_url: string;
  /** True once this listener uploaded a photo of their own. */
  has_photo?: boolean;
  /** `photo` or `generated`: which of the two `avatar_url` points at right now. */
  avatar_style?: 'photo' | 'generated';
  created_at: number;
}

export interface AuthResponse {
  token: string;
  expires_at: number;
  user: AccountUser;
}

export interface LibraryEntry {
  id: string;
  at: number;
  listened_ms?: number;
}

export interface AccountLibrary {
  likes: LibraryEntry[];
  history: LibraryEntry[];
  searches: { q: string; count: number }[];
  stats: { plays: number; listened_minutes: number; likes: number };
}

export interface MeResponse {
  user: AccountUser;
  library: AccountLibrary;
}

/** One thing that happened, as the account endpoint wants it. */
export type AccountEvent =
  | {
      type: 'play';
      /** Stable per play, so a progress update replaces the earlier report. */
      client_id: string;
      track_id: string;
      duration_ms: number;
      listened_ms: number;
      completed?: boolean;
      context?: string;
      /** Epoch milliseconds when the play began. */
      at: number;
    }
  | { type: 'like' | 'unlike'; track_id: string; at: number }
  | { type: 'search'; q: string; at: number };

/* ------------------------------------------------------------------ status page */

export type ComponentState = 'ok' | 'degraded' | 'down' | 'unknown';
export type DayState = 'ok' | 'degraded' | 'down' | 'none';

/** One day on a component's 90-day bar. `u` is the uptime percent, null when nothing was measured. */
export interface UptimeDay {
  synthetic?: boolean;
  d: string;
  u: number | null;
  s: DayState;
  ms: number | null;
  p95: number | null;
}

export interface UptimeComponent {
  id: string;
  name: string;
  description: string;
  endpoint: string;
  state: ComponentState;
  uptime_90d: number | null;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  /** 48 half-hour buckets, `[epoch seconds, mean ms | null]`. */
  latency_24h: [number, number | null][];
  days: UptimeDay[];
}

export interface UptimeIncident {
  id: number | string;
  component: string;
  name: string;
  title: string;
  severity: 'degraded' | 'down' | string;
  started_at: number;
  resolved_at: number | null;
}

export interface UptimeSnapshot {
  restarts?: number[];
  generated_at: number;
  retention_days: number;
  overall: { state: ComponentState; message: string; uptime_90d: number | null };
  components: UptimeComponent[];
  incidents: UptimeIncident[];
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
  /** A framed cover photo, as a small data URL. Absent means the tracks' covers are shown. */
  cover?: string;
  createdAt: number;
  updatedAt: number;
}

export interface QueueOrigin {
  /** Where the queue came from, so the header can say "Playing from Search". */
  label: string;
  href?: string;
}
