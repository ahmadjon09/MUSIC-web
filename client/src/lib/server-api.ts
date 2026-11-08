/**
 * Server-side API access for SSR pages.
 *
 * The API requires a session, so the server opens its own and reuses it for all
 * requests from this process. The session is bound to the *server's* IP and
 * User-Agent, which is exactly right: the browser never sees this token, and
 * the pages it renders are already-rendered HTML.
 */

import type { Artist, ArtistList, Genre, PlaylistList, Track, TrackList } from './types';

// Server-side requests can use an internal base (e.g. the Space's own origin);
// PUBLIC_API_BASE stays the browser-facing one.
const API_BASE = (
  import.meta.env.API_BASE_INTERNAL ||
  import.meta.env.PUBLIC_API_BASE ||
  'http://127.0.0.1:7861'
).replace(/\/$/, '');

if (!/^https?:\/\//.test(API_BASE)) {
  throw new Error(`server-api needs an absolute API origin, got ${JSON.stringify(API_BASE)}`);
}
const SERVER_UA = 'AuralisSSR/1.0';

// Catalogue routes enforce the same allow-list for server and browser calls.
// A server fetch does not add Origin automatically; identify our configured site.
const SSR_HEADERS = {
  'User-Agent': SERVER_UA,
  Accept: 'application/json',
  Origin: import.meta.env.PUBLIC_SITE_URL || 'http://localhost:4321',
} as const;

interface SessionState {
  token: string;
  expiresAt: number;
}

let cached: SessionState | null = null;
let inflight: Promise<SessionState> | null = null;

async function getSession(): Promise<SessionState> {
  if (cached && cached.expiresAt * 1000 > Date.now() + 60_000) return cached;
  if (inflight) return inflight;
  inflight = (async () => {
    const response = await fetch(`${API_BASE}/api/v1/session`, {
      method: 'POST',
      headers: { ...SSR_HEADERS, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) throw new Error(`session_failed_${response.status}`);
    const data = (await response.json()) as { token: string; expires_at: number };
    cached = { token: data.token, expiresAt: data.expires_at };
    return cached;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}


async function get<T>(path: string, retry = true): Promise<T> {
  const session = await getSession();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { ...SSR_HEADERS, 'X-Session-Token': session.token },
  });
  if (response.status === 401 && retry) {
    cached = null;
    return get<T>(path, false);
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    throw new ServerApiError(payload?.error?.message ?? `Request failed (${response.status})`, response.status, payload?.error?.code);
  }
  return (await response.json()) as T;
}

export class ServerApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ServerApiError';
    this.status = status;
    this.code = code;
  }
}

/** Never throw from a page render: degrade to an empty state instead. */
async function safe<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    console.error('[ssr]', (error as Error).message);
    return fallback;
  }
}

export const serverApi = {
  charts: (limit = 18) => safe(get<TrackList>(`/api/v1/charts?limit=${limit}`), { items: [], next_cursor: null }),
  genre: (slug: string, limit = 18) =>
    safe(get<TrackList>(`/api/v1/genres/${slug}?limit=${limit}`), { items: [], next_cursor: null }),
  genres: () => safe(get<Genre[]>('/api/v1/genres'), [] as Genre[]),
  searchTracks: (query: string, limit = 24) =>
    safe(
      get<TrackList>(`/api/v1/search?q=${encodeURIComponent(query)}&type=tracks&limit=${limit}`),
      { items: [], next_cursor: null },
    ),
  searchArtists: (query: string, limit = 12) =>
    safe(get<ArtistList>(`/api/v1/search?q=${encodeURIComponent(query)}&type=artists&limit=${limit}`), {
      items: [],
      next_cursor: null,
    }),
  searchPlaylists: (query: string, limit = 12) =>
    safe(get<PlaylistList>(`/api/v1/search?q=${encodeURIComponent(query)}&type=playlists&limit=${limit}`), {
      items: [],
      next_cursor: null,
    }),
  track: (id: string) => get<{ track: Track }>(`/api/v1/tracks/${id}`),
  related: (id: string, limit = 12) =>
    safe(get<TrackList>(`/api/v1/tracks/${id}/related?limit=${limit}`), { items: [], next_cursor: null }),
  artist: (id: string) => get<Artist>(`/api/v1/artists/${id}`),
  artistTracks: (id: string, limit = 24) =>
    safe(get<TrackList>(`/api/v1/artists/${id}/tracks?limit=${limit}`), { items: [], next_cursor: null }),
  playlist: (id: string) => get<import('./types').Playlist>(`/api/v1/playlists/${id}`),
  health: () => safe(get<{ status: string; version: string }>('/api/v1/healthz'), { status: 'unknown', version: '' }),
};

export { API_BASE };
