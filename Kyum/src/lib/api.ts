/**
 * One place that knows about sessions, accounts, retries and the error
 * envelope. Two credentials travel separately, like the API expects:
 *  - the anonymous session (`X-Session-Token`) — opened once, refreshed
 *    transparently, so a tab left open all day never shows an error;
 *  - the account token (`X-Auth-Token`) — only after sign-in, only on the
 *    calls that need it, so catalogue reads stay edge-cacheable.
 */

import { API_BASE } from "./env";
import type {
  AccountState,
  Artist,
  AuthResponse,
  Genre,
  Health,
  MeResponse,
  Playlist,
  RecognitionResponse,
  Session,
  StreamTicket,
  Track,
  TrackList,
} from "./types";

export class ApiError extends Error {
  code: string;
  status: number;
  retryAfter?: number;

  constructor(message: string, code: string, status: number, retryAfter?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }

  /** The anonymous session expired — refreshable without the listener noticing. */
  get isSessionError(): boolean {
    return this.code === "session_required" || this.code === "session_invalid";
  }
}

const CREDENTIAL_REFUSALS = new Set(["auth_required", "auth_invalid", "invalid_credentials"]);

/** Account-scoped prefixes: everything else is shared catalogue data. */
const ACCOUNT_PATHS = [
  "/api/v1/auth/",
  "/api/v1/me",
  "/api/v1/admin/",
  "/api/v1/dm/",
  "/api/v1/users/",
  "/api/v1/artists/",
  "/api/v1/recommendations",
];

function carriesAccountToken(path: string): boolean {
  return ACCOUNT_PATHS.some((prefix) => path.startsWith(prefix));
}

let authToken: string | null = null;
let authInvalidHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

/** Called once when the server says the stored account token is no longer valid. */
export function onAuthInvalid(handler: (() => void) | null): void {
  authInvalidHandler = handler;
}

const SESSION_STORAGE = "kyum.session.v1";
const DEVICE_KEY = "kyum.device.v1";

interface SessionState {
  token: string;
  expiresAt: number;
}

let session: SessionState | null = null;
let sessionPromise: Promise<SessionState> | null = null;

function readStoredSession(): SessionState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionState;
    if (!parsed.token || parsed.expiresAt * 1000 < Date.now() + 15_000) return null;
    return parsed;
  } catch {
    return null;
  }
}

function storeSession(state: SessionState | null): void {
  session = state;
  if (typeof window === "undefined") return;
  try {
    if (state) window.sessionStorage.setItem(SESSION_STORAGE, JSON.stringify(state));
    else window.sessionStorage.removeItem(SESSION_STORAGE);
  } catch {
    /* private mode — the in-memory copy still works */
  }
}

/** The name this browser goes by: one random value, kept, so re-signing in
 * replaces this device's own sign-in instead of adding another one. */
export function deviceId(): string {
  if (typeof window === "undefined") return "";
  try {
    const stored = window.localStorage.getItem(DEVICE_KEY);
    if (stored && /^[A-Za-z0-9_.:-]{6,64}$/.test(stored)) return stored;
    const bytes = new Uint8Array(12);
    if (typeof crypto?.getRandomValues === "function") crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    const made = `kyum-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    window.localStorage.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    return "";
  }
}

export async function ensureSession(force = false): Promise<SessionState> {
  if (!force && session && session.expiresAt * 1000 > Date.now() + 30_000) return session;
  if (!force && !session) {
    const stored = readStoredSession();
    if (stored) {
      session = stored;
      return stored;
    }
  }
  if (sessionPromise) return sessionPromise;

  sessionPromise = (async () => {
    const response = await fetch(`${API_BASE}/api/v1/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.ok) throw new ApiError("Sessiya ochib bo'lmadi.", "session_failed", response.status);
    const data = (await response.json()) as Session;
    const state: SessionState = { token: data.token, expiresAt: data.expires_at };
    storeSession(state);
    return state;
  })();

  try {
    return await sessionPromise;
  } finally {
    sessionPromise = null;
  }
}

async function safeJson(response: Response) {
  try {
    return (await response.json()) as {
      error?: { code?: string; message?: string; retry_after?: number };
    };
  } catch {
    return null;
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  keepalive?: boolean;
  _retried?: boolean;
}

async function request<T>(method: string, path: string, body: unknown, options: RequestOptions): Promise<T> {
  const { token } = await ensureSession();
  const headers: Record<string, string> = { "X-Session-Token": token };
  if (authToken && carriesAccountToken(path)) headers["X-Auth-Token"] = authToken;
  if (path.startsWith("/api/v1/auth/")) {
    const device = deviceId();
    if (device) headers["X-Device-Id"] = device;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: options.signal,
      keepalive: options.keepalive,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("Serverga ulanib bo'lmadi.", "network_error", 0);
  }

  if (response.status === 401) {
    const payload = await safeJson(response);
    const code = payload?.error?.code ?? "";
    if (!CREDENTIAL_REFUSALS.has(code) && !options._retried) {
      storeSession(null);
      await ensureSession(true);
      return request<T>(method, path, body, { ...options, _retried: true });
    }
    if (code === "auth_invalid") authInvalidHandler?.();
    throw new ApiError(payload?.error?.message ?? "Davom etish uchun kiring.", code || "unauthorized", 401);
  }

  if (response.status === 429) {
    const payload = await safeJson(response);
    const retryAfter = Number(response.headers.get("Retry-After") ?? payload?.error?.retry_after ?? 30);
    throw new ApiError(
      payload?.error?.message ?? "Biroz sekinroq.",
      payload?.error?.code === "account_locked" ? "account_locked" : "rate_limited",
      429,
      retryAfter,
    );
  }

  if (!response.ok) {
    const payload = await safeJson(response);
    throw new ApiError(
      payload?.error?.message ?? "So'rov bajarilmadi.",
      payload?.error?.code ?? "request_failed",
      response.status,
    );
  }
  return (await response.json()) as T;
}

export async function apiGet<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>("GET", path, undefined, options);
}
export async function apiPost<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>("POST", path, body ?? {}, options);
}
export async function apiPatch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>("PATCH", path, body, options);
}
export async function apiDelete<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>("DELETE", path, undefined, options);
}

/** A read that needs no session: the status page and the sitemap builder. */
export async function apiPublicGet<T>(path: string, options: { signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { headers: { Accept: "application/json" }, signal: options.signal });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("Serverga ulanib bo'lmadi.", "network_error", 0);
  }
  if (!response.ok) throw new ApiError("So'rov bajarilmadi.", "request_failed", response.status);
  return (await response.json()) as T;
}

/** A multipart upload sets its own Content-Type, so it cannot ride `request`. */
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const { token } = await ensureSession();
  const headers: Record<string, string> = { "X-Session-Token": token };
  if (authToken && carriesAccountToken(path)) headers["X-Auth-Token"] = authToken;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { method: "POST", headers, body: form });
  } catch {
    throw new ApiError("Serverga ulanib bo'lmadi.", "network_error", 0);
  }
  if (!response.ok) {
    const payload = await safeJson(response);
    throw new ApiError(payload?.error?.message ?? "Yuklash amalga oshmadi.", payload?.error?.code ?? "request_failed", response.status);
  }
  return (await response.json()) as T;
}

/** Absolute URL for a signed, possibly relative stream path. */
export function absoluteStreamUrl(url: string): string {
  return url.startsWith("http") ? url : `${API_BASE}${url}`;
}

function cursorOf(cursor?: string | null): string {
  return cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
}

const GENRE_TTL_MS = 10 * 60_000;
let genreCache: { at: number; value: Promise<Genre[]> } | null = null;

export const api = {
  health: () => apiPublicGet<Health>("/api/v1/healthz"),

  searchTracks: (q: string, cursor?: string | null, limit = 24, signal?: AbortSignal) =>
    apiGet<TrackList>(`/api/v1/search?q=${encodeURIComponent(q)}&type=tracks&limit=${limit}${cursorOf(cursor)}`, { signal }),
  searchArtists: (q: string, cursor?: string | null, limit = 24) =>
    apiGet<{ items: Artist[]; next_cursor?: string | null }>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=artists&limit=${limit}${cursorOf(cursor)}`,
    ),
  searchPlaylists: (q: string, cursor?: string | null, limit = 24) =>
    apiGet<{ items: Playlist[]; next_cursor?: string | null }>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=playlists&limit=${limit}${cursorOf(cursor)}`,
    ),
  suggestions: (q: string, signal?: AbortSignal) =>
    apiGet<{ tracks: Track[]; artists: Artist[] }>(`/api/v1/search/suggest?q=${encodeURIComponent(q)}`, { signal }),

  track: (id: string) => apiGet<{ track: Track }>(`/api/v1/tracks/${id}`),
  related: (id: string, limit = 12, cursor?: string | null, signal?: AbortSignal) =>
    apiGet<TrackList>(`/api/v1/tracks/${id}/related?limit=${limit}${cursorOf(cursor)}`, { signal }),
  waveform: (id: string) => apiGet<{ peaks: number[] }>(`/api/v1/tracks/${id}/waveform`),
  lookup: (ids: string[]) => apiPost<TrackList>("/api/v1/tracks/lookup", { ids: ids.slice(0, 60) }),

  artist: (id: string) => apiGet<Artist>(`/api/v1/artists/${id}`),
  artistTracks: (id: string, cursor?: string | null, limit = 24) =>
    apiGet<TrackList>(`/api/v1/artists/${id}/tracks?limit=${limit}${cursorOf(cursor)}`),

  playlist: (id: string) => apiGet<Playlist>(`/api/v1/playlists/${id}`),
  playlistRelated: (id: string, limit = 24, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/playlists/${id}/related?limit=${limit}${cursorOf(cursor)}`),

  charts: (limit = 20, cursor?: string | null) => apiGet<TrackList>(`/api/v1/charts?limit=${limit}${cursorOf(cursor)}`),

  genres: () => {
    const now = Date.now();
    if (genreCache && now - genreCache.at < GENRE_TTL_MS) return genreCache.value;
    const value = apiGet<Genre[]>("/api/v1/genres");
    genreCache = { at: now, value };
    value.catch(() => {
      genreCache = null;
    });
    return value;
  },
  genre: (slug: string, limit = 24, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/genres/${slug}?limit=${limit}${cursorOf(cursor)}`),

  recommendations: (
    input: { seeds?: string[]; genres?: string[]; exclude?: string[]; limit?: number; cursor?: string | null },
    signal?: AbortSignal,
  ) => {
    const seeds = (input.seeds ?? []).slice(0, 6).join(",");
    const genres = (input.genres ?? []).slice(0, 3).join(",");
    const exclude = (input.exclude ?? []).slice(0, 120).join(",");
    const limit = input.limit ?? 24;
    return apiGet<TrackList>(
      `/api/v1/recommendations?seeds=${encodeURIComponent(seeds)}&genres=${encodeURIComponent(genres)}&exclude=${encodeURIComponent(exclude)}&limit=${limit}${cursorOf(input.cursor)}`,
      { signal },
    );
  },

  resolve: (id: string) => apiGet<StreamTicket>(`/api/v1/resolve/${id}`),
  prefetch: (id: string) => apiPost<{ status: string }>(`/api/v1/prefetch/${id}`).catch(() => ({ status: "skipped" })),
  streamStatus: (id: string) =>
    apiGet<{ state: string; available_bytes: number; total_bytes: number }>(`/api/v1/stream/${id}/status`),

  lyrics: (id: string) =>
    apiGet<{ available: boolean; text?: string; lines?: Array<{ t: number; text: string }> }>(`/api/v1/lyrics/${id}`),
  recognize: (blob: Blob) => apiPost<RecognitionResponse>("/api/v1/recognize", blob),

  /* accounts */
  register: (email: string, password: string, displayName?: string, termsAccepted = false) =>
    apiPost<AuthResponse>(
      displayName === undefined ? "/api/v1/auth/register" : "/api/v1/auth/register-v2",
      { email, password, display_name: displayName, terms_accepted: termsAccepted },
    ),
  login: (email: string, password: string) => apiPost<AuthResponse>("/api/v1/auth/login", { email, password }),
  logout: () => apiPost<{ ok: boolean }>("/api/v1/auth/logout"),
  me: () => apiGet<MeResponse>("/api/v1/me"),
  updateProfile: (patch: { display_name?: string; avatar_seed?: string }) =>
    apiPatch<AccountState & { user?: unknown }>("/api/v1/me", patch),
  accountState: (version?: number) =>
    apiGet<AccountState>(`/api/v1/me/state${version === undefined ? "" : `?version=${version}`}`),
  patchState: (changes: Partial<AccountState>) => apiPatch<AccountState>("/api/v1/me/state", { changes }),
  feed: (refresh = false) =>
    refresh ? apiPost<TrackList>("/api/v1/me/feed/refresh") : apiGet<TrackList>("/api/v1/me/feed"),
  sendEvents: (events: unknown[], options: { keepalive?: boolean } = {}) =>
    apiPost<{ plays: number; likes: number; searches: number; skipped: number }>(
      "/api/v1/me/events",
      { events: events.slice(0, 100) },
      options,
    ),
  sync: (snapshot: { likes: { id: string; at: number }[]; history: { id: string; at: number }[]; searches: string[] }) =>
    apiPost<AccountState>("/api/v1/me/sync", snapshot),
  deleteAccount: (password: string) => apiPost<{ ok: boolean }>("/api/v1/me/delete", { password }),
  uploadPhoto: (file: Blob) => {
    const form = new FormData();
    form.append("file", file, file instanceof File ? file.name : "photo.jpg");
    return apiUpload<{ user?: unknown }>("/api/v1/me/photo", form);
  },

  /* social */
  followUser: (id: string) => apiPost<{ ok: boolean; following: boolean }>(`/api/v1/users/${id}/follow`),
  unfollowUser: (id: string) => apiDelete<{ ok: boolean; following: boolean }>(`/api/v1/users/${id}/follow`),
  followState: (id: string) =>
    apiGet<{ is_following: boolean; followers: number; following: number }>(`/api/v1/users/${id}/follow-state`),
};
