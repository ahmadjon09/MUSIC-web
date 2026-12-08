/** The shapes the API actually sends (server: pydantic models). */

export interface Track {
  id: string;
  title: string;
  artist: string;
  artists?: string[];
  album?: string | null;
  genre?: string | null;
  duration_ms: number;
  artwork_url?: string | null;
  source: string;
  source_url?: string | null;
  created_at?: number;
  plays?: number;
  likes?: number;
}

export interface TrackList {
  items: Track[];
  next_cursor?: string | null;
}

export interface Artist {
  id: string;
  name: string;
  image_url?: string | null;
  track_count?: number;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string | null;
  cover_url?: string | null;
  track_ids: string[];
  tracks?: Track[];
  created_at?: number;
  updated_at?: number;
  owner_id?: string;
  visibility?: "private" | "unlisted" | "public";
}

export interface Genre {
  id: string;
  slug: string;
  name_uz: string;
  name_ru: string;
  name_en: string;
}

export interface Session {
  token: string;
  expires_at: number;
}

export interface StreamTicket {
  track_id: string;
  stream_url: string;
  expires_at: number;
  total_bytes: number;
}

export interface AccountUser {
  id: string;
  email: string;
  display_name?: string | null;
  avatar_seed?: string | null;
  avatar_url?: string | null;
  is_admin?: boolean;
  created_at?: number;
}

export interface AuthResponse {
  token: string;
  expires_at: number;
  user: AccountUser;
}

export interface MeResponse {
  user: AccountUser;
}

export interface MediaImage {
  url: string;
}

export interface Health {
  ok?: boolean;
  status?: string;
  draining?: boolean;
}

export interface RecognitionResponse {
  track_id?: string;
  matches?: Array<{ track_id: string; score: number; track?: Track }>;
}

/** Account-state documents (server: AccountDocuments) — the shared library. */
export interface AccountState {
  version?: number;
  likes?: Array<{ id: string; at: number }>;
  playlists?: Playlist[];
  history?: Array<{ id: string; at: number }>;
  searches?: string[];
  requests?: Array<{ query: string; status: string; created_at: number }>;
  following?: string[];
  following_artists?: string[];
  settings?: Record<string, unknown>;
}

export interface RequestItem {
  query: string;
  status: string;
  created_at: number;
}
