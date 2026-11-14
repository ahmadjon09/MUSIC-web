/** Server-only catalog reads. Account cookies are forwarded only on personal requests. */

import type {
  Artist,
  ArtistList,
  Genre,
  PlaylistList,
  Track,
  TrackList,
} from "./types";

// Server-side requests can use an internal base (e.g. the Space's own origin);
// PUBLIC_API_BASE stays the browser-facing one.
const API_BASE = (
  import.meta.env.API_BASE_INTERNAL ||
  import.meta.env.PUBLIC_API_BASE ||
  "http://127.0.0.1:7861"
).replace(/\/$/, "");

if (!/^https?:\/\//.test(API_BASE)) {
  throw new Error(
    `server-api needs an absolute API origin, got ${JSON.stringify(API_BASE)}`,
  );
}
const SERVER_UA = "AuralisSSR/1.0";

// Catalogue routes enforce the same allow-list for server and browser calls.
// A server fetch does not add Origin automatically; identify our configured site.
const SSR_HEADERS = {
  "User-Agent": SERVER_UA,
  Accept: "application/json",
  Origin: import.meta.env.PUBLIC_SITE_URL || "http://localhost:4321",
} as const;

/** Read TTLs, in seconds. Charts move, tracks and artist pages do not. */
const TTL = {
  charts: 60,
  genre: 120,
  genres: 600,
  search: 45,
  track: 300,
  related: 120,
  artist: 300,
  artistTracks: 120,
  playlist: 300,
} as const;

const MEMO_LIMIT = 400;
const memo = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

function remember(key: string, value: unknown): void {
  if (memo.size >= MEMO_LIMIT) {
    // Oldest insertion first; a Map keeps that order for us.
    const oldest = memo.keys().next();
    if (!oldest.done) memo.delete(oldest.value);
  }
  memo.set(key, { at: Date.now(), value });
}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: SSR_HEADERS,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new ServerApiError(
      payload?.error?.message ?? `Request failed (${response.status})`,
      response.status,
      payload?.error?.code,
    );
  }
  return (await response.json()) as T;
}

/** Memoised read: one upstream call per path per TTL, coalesced while in flight. */
async function read<T>(path: string, ttlSeconds: number): Promise<T> {
  const hit = memo.get(path);
  if (hit && Date.now() - hit.at < ttlSeconds * 1000) return hit.value as T;

  const running = inflight.get(path);
  if (running) return running as Promise<T>;

  const task = get<T>(path)
    .then((value) => {
      remember(path, value);
      return value;
    })
    .finally(() => inflight.delete(path));
  inflight.set(path, task as Promise<unknown>);
  return task;
}

export class ServerApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ServerApiError";
    this.status = status;
    this.code = code;
  }
}

/** Never throw from a page render: degrade to an empty state instead. */
async function safe<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    // Catalog failure must not prevent account or navigation rendering.
    return fallback;
  }
}

const emptyTracks: TrackList = { items: [], next_cursor: null };

function withCursor(path: string, cursor?: string | null): string {
  return cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path;
}

export const serverApi = {
  charts: (limit = 18, cursor?: string | null) =>
    safe(
      read<TrackList>(
        withCursor(`/api/v1/charts?limit=${limit}`, cursor),
        TTL.charts,
      ),
      emptyTracks,
    ),
  genre: (slug: string, limit = 18, cursor?: string | null) =>
    safe(
      read<TrackList>(
        withCursor(`/api/v1/genres/${slug}?limit=${limit}`, cursor),
        TTL.genre,
      ),
      emptyTracks,
    ),
  genres: () =>
    safe(read<Genre[]>("/api/v1/genres", TTL.genres), [] as Genre[]),
  searchTracks: (query: string, limit = 24, cookie?: string) =>
    safe(
      fetch(
        `${API_BASE}/api/v1/search?q=${encodeURIComponent(query)}&type=tracks&limit=${limit}`,
        {
          headers: cookie ? { Cookie: cookie } : {},
          signal: AbortSignal.timeout(20000),
        },
      ).then(async (response) => {
        if (!response.ok) throw new Error("Search temporarily unavailable");
        return response.json() as Promise<TrackList>;
      }),
      emptyTracks,
    ),
  searchArtists: (query: string, limit = 12) =>
    safe(
      read<ArtistList>(
        `/api/v1/search?q=${encodeURIComponent(query)}&type=artists&limit=${limit}`,
        TTL.search,
      ),
      { items: [], next_cursor: null },
    ),
  searchPlaylists: (query: string, limit = 12) =>
    safe(
      read<PlaylistList>(
        `/api/v1/search?q=${encodeURIComponent(query)}&type=playlists&limit=${limit}`,
        TTL.search,
      ),
      { items: [], next_cursor: null },
    ),
  track: (id: string) => get<{ track: Track }>(`/api/v1/tracks/${id}`),
  related: (id: string, limit = 12) =>
    safe(
      read<TrackList>(
        `/api/v1/tracks/${id}/related?limit=${limit}`,
        TTL.related,
      ),
      emptyTracks,
    ),
  artist: (id: string) => get<Artist>(`/api/v1/artists/${id}`),
  artistTracks: (id: string, limit = 24, cursor?: string | null) =>
    safe(
      read<TrackList>(
        withCursor(`/api/v1/artists/${id}/tracks?limit=${limit}`, cursor),
        TTL.artistTracks,
      ),
      emptyTracks,
    ),
  playlist: (id: string) =>
    get<import("./types").Playlist>(`/api/v1/playlists/${id}`),
  health: () =>
    safe(read<{ status: string; version: string }>("/api/v1/healthz", 30), {
      status: "unknown",
      version: "",
    }),
};

export { API_BASE };
