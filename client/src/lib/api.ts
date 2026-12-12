import { t } from './i18n';
import type { Documents } from './accountSync';
import { listeningSnapshot } from './listening-cache';
import { absolutizeAssets } from './assets';
import { networkLevel, reportNetwork } from './network';
import { usePrefs } from '../stores/prefs';
/**
 * API client: one place that knows about sessions, accounts, signed stream URLs,
 * retries, cancellation and the error envelope.
 *
 * Two kinds of credential travel separately:
 *  - the anonymous *session* token (`X-Session-Token`): every visitor has one, it is
 *    fetched once and refreshed transparently, so a tab left open all day never
 *    shows an error;
 *  - the *account* token (`X-Auth-Token`): only after sign-in, and only on the few
 *    calls that need it (see `carriesAccountToken`).
 */

import type {
  AccountEvent,
  AccountLibrary,
  AccountUser,
  Artist,
  ArtistList,
  AuthResponse,
  CatalogDiagnostics,
  Genre,
  Health,
  Lyrics,
  MeResponse,
  Playlist,
  PlaylistList,
  RecognitionResponse,
  Session,
  StreamTicket,
  Track,
  TrackList,
  UptimeSnapshot,
} from './types';

/**
 * Origin the browser calls.
 *
 * Empty string means "same origin": requests go to /api/v1/... and are proxied by
 * the app (see src/pages/api/[...path].ts). That is the local-preview and
 * single-origin-demo case. In production this is the Space origin set in
 * PUBLIC_API_BASE and the API answers CORS directly.
 */
const API_BASE = __API_BASE__.replace(/\/$/, '');
const TURNSTILE_KEY = (
  typeof __TURNSTILE_SITE_KEY__ !== 'undefined'
    ? __TURNSTILE_SITE_KEY__
    : (import.meta.env?.PUBLIC_TURNSTILE_SITE_KEY || '')
).trim();
const SESSION_STORAGE = 'auralis.session.v1';

export class ApiError extends Error {
  code: string;
  status: number;
  retryAfter?: number;

  constructor(message: string, code: string, status: number, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }

  /** The anonymous session is missing or expired (refreshable without the listener noticing). */
  get isAuthError(): boolean {
    return this.code === 'session_required' || this.code === 'session_invalid';
  }

  /** The listener's own credentials were refused: a wrong password, a taken address, a lockout. */
  get isAccountError(): boolean {
    return ACCOUNT_ERROR_CODES.has(this.code);
  }
}

/** 401s and 409s that are about an account, not about the anonymous session. */
const ACCOUNT_ERROR_CODES = new Set([
  'auth_required',
  'auth_invalid',
  'invalid_credentials',
  'email_taken',
  'account_locked',
  'account_banned',
]);

/**
 * A 401 with one of these codes says the *credentials* were refused. It must not
 * refresh the anonymous session: that fixes nothing, and for a wrong password it
 * just repeats the failed request.
 */
const CREDENTIAL_REFUSALS = new Set(['auth_required', 'auth_invalid', 'invalid_credentials']);

let authToken: string | null = null;
let authInvalidHandler: (() => void) | null = null;

/** The account token to send with account-scoped calls (null = signed out). */
export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

let accountId: string | null = null;

/** Who is signed in, for the parts that must not mix two people's data (the outbox). */
export function setAccountId(id: string | null): void {
  accountId = id;
}

export function getAccountId(): string | null {
  return accountId;
}

/** Called once when the server says the stored account token is no longer valid. */
export function onAuthInvalid(handler: (() => void) | null): void {
  authInvalidHandler = handler;
}

/**
 * Which calls carry the account token. Everything else is catalogue data that is
 * the same for every listener, and keeping the header off those calls is what lets
 * the edge cache keep serving them to signed-in listeners too.
 */
const ACCOUNT_PATHS = [
  '/api/v1/admin/',
  '/api/v1/auth/',
  '/api/v1/me',
  '/api/v1/media/',
  '/api/v1/dm/',
  '/api/v1/users/',
  '/api/v1/artists/',
  '/api/v1/recommendations',
];

export function carriesAccountToken(path: string): boolean {
  return ACCOUNT_PATHS.some((prefix) => path.startsWith(prefix));
}

interface SessionState {
  token: string;
  expiresAt: number;
}

let session: SessionState | null = null;
let sessionPromise: Promise<SessionState> | null = null;

function readStoredSession(): SessionState | null {
  if (typeof window === 'undefined') return null;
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
  if (typeof window === 'undefined') return;
  try {
    if (state) window.sessionStorage.setItem(SESSION_STORAGE, JSON.stringify(state));
    else window.sessionStorage.removeItem(SESSION_STORAGE);
  } catch {
    /* private mode / quota — the in-memory copy still works */
  }
}

/** Load Turnstile lazily, only when a site key is configured. */
async function getTurnstileToken(): Promise<string> {
  if (!TURNSTILE_KEY) return '';
  const w = window as unknown as {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string };
  };
  if (!w.turnstile) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('turnstile_load_failed'));
      document.head.appendChild(script);
    });
  }
  return new Promise<string>((resolve) => {
    const holder = document.createElement('div');
    holder.style.position = 'fixed';
    holder.style.insetBlockEnd = '-9999px';
    document.body.appendChild(holder);
    const timer = window.setTimeout(() => resolve(''), 12_000);
    w.turnstile!.render(holder, {
      sitekey: TURNSTILE_KEY,
      size: 'invisible',
      callback: (token: string) => {
        window.clearTimeout(timer);
        holder.remove();
        resolve(token);
      },
      'error-callback': () => {
        window.clearTimeout(timer);
        holder.remove();
        resolve('');
      },
    });
  });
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
    const turnstileToken = await getTurnstileToken();
    const response = await fetch(`${API_BASE}/api/v1/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnstile_token: turnstileToken }),
    });
    if (!response.ok) {
      const payload = await safeJson(response);
      throw new ApiError(
        payload?.error?.message ?? t("Could not open a session."),
        payload?.error?.code ?? 'session_failed',
        response.status,
      );
    }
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

async function safeJson(response: Response): Promise<{ error?: { code?: string; message?: string; retry_after?: number } } | null> {
  try {
    return (await response.json()) as { error?: { code?: string; message?: string; retry_after?: number } };
  } catch {
    return null;
  }
}

interface RequestOptions {
  signal?: AbortSignal;
  /** Lets a request outlive the page: used to flush listening events while it closes. */
  keepalive?: boolean;
  /** Extra headers for one call (e.g. the quality hint on a resolve). */
  headers?: Record<string, string>;
  /** Internal: prevents infinite refresh loops. */
  _retried?: boolean;
}

export async function apiGet<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>('GET', path, undefined, options);
}

export async function apiPost<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>('POST', path, body, options);
}

export async function apiPatch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>('PATCH', path, body, options);
}

export async function apiDelete<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>('DELETE', path, undefined, options);
}

/**
 * A multipart upload. Separate from `request` because a `FormData` body must set its own
 * `Content-Type` (with the boundary), which only the browser can build.
 */
export async function apiUpload<T>(path: string, form: FormData, options: RequestOptions = {}): Promise<T> {
  const { token } = await ensureSession();
  const headers: Record<string, string> = { 'X-Session-Token': token };
  if (authToken && carriesAccountToken(path)) headers['X-Auth-Token'] = authToken;
  // Sign-in and register keep this browser's own token from piling up (see `deviceId`).
  if (path.startsWith('/api/v1/auth/')) {
    const device = deviceId();
    if (device) headers['X-Device-Id'] = device;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { method: 'POST', headers, body: form, signal: options.signal });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(t("The server is unreachable. Check your connection."), 'network_error', 0);
  }
  if (response.status === 401) {
    const payload = await safeJson(response);
    const code = payload?.error?.code ?? '';
    if (!CREDENTIAL_REFUSALS.has(code) && !options._retried) {
      storeSession(null);
      await ensureSession(true);
      return apiUpload<T>(path, form, { ...options, _retried: true });
    }
    if (code === 'auth_invalid') authInvalidHandler?.();
    throw new ApiError(payload?.error?.message ?? t("Sign in to continue."), code || 'unauthorized', 401);
  }
  if (!response.ok) {
    const payload = await safeJson(response);
    const message = payload?.error?.message ?? t("That upload failed.");
    const error = new ApiError(message, payload?.error?.code ?? 'request_failed', response.status);
    if (response.status >= 500) console.warn(`[KYUM] API POST ${path} failed (${response.status}): ${message}`);
    throw error;
  }
  return absolutizeAssets((await response.json()) as T);
}

/**
 * The name this browser goes by. One random value, made once and kept, so signing in
 * again on this device replaces its own sign-in instead of adding another one, while a
 * second device stays signed in. It identifies a browser, never a person, and the server
 * only ever sees it next to a token.
 */
const DEVICE_KEY = 'auralis.device.v1';
export function deviceId(): string {
  if (typeof window === 'undefined') return '';
  try {
    const stored = window.localStorage.getItem(DEVICE_KEY);
    if (stored && /^[A-Za-z0-9_.:-]{6,64}$/.test(stored)) return stored;
    const bytes = new Uint8Array(12);
    if (typeof crypto?.getRandomValues === 'function') crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    const made = `web-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    window.localStorage.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    return '';
  }
}

/** Build the public avatar URL for a generated 16-64 hex seed. */
export function avatarUrlForSeed(seed: string): string {
  return `${API_BASE}/api/v1/avatar/${seed}.svg`;
}

const SOURCE_WARN_COOLDOWN_MS = 60_000;
let lastSourceWarn = { header: '', at: 0 };

function reportSourceHeader(header: string | null): void {
  if (!header) return;
  const states: Record<string, string> = {};
  for (const part of header.split(';')) {
    const [key, value] = part.split('=').map((s) => s.trim());
    if (key && value) states[key] = value;
  }
  const primary = states.primary;
  if (!primary || primary === 'ok' || primary === 'empty' || primary === 'idle') return;
  const now = Date.now();
  if (lastSourceWarn.header === header && now - lastSourceWarn.at < SOURCE_WARN_COOLDOWN_MS) return;
  lastSourceWarn = { header, at: now };
  const discovery = states.discovery ?? 'unknown';
  console.warn(
    `[KYUM] Primary audio catalogue is ${primary} (secondary=${discovery}). Check /api/v1/diagnostics/catalog for details.`,
  );
}

/**
 * A read that needs no session. The status page uses it: a page that reports on
 * the API must keep working when the thing it reports on (session issuing
 * included) is the part that is down.
 */
export async function apiPublicGet<T>(path: string, options: { signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json' },
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(t("The server is unreachable. Check your connection."), 'network_error', 0);
  }
  if (!response.ok) throw new ApiError(t("That request failed."), 'request_failed', response.status);
  return absolutizeAssets((await response.json()) as T);
}

async function request<T>(
  method: string,
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<T> {
  const { token } = await ensureSession();
  const headers: Record<string, string> = { 'X-Session-Token': token, ...options.headers };
  if (authToken && carriesAccountToken(path)) headers['X-Auth-Token'] = authToken;
  // Sign-in and register keep this browser's own token from piling up (see `deviceId`).
  if (path.startsWith('/api/v1/auth/')) {
    const device = deviceId();
    if (device) headers['X-Device-Id'] = device;
  }
  if (body !== undefined && !(body instanceof Blob)) headers['Content-Type'] = 'application/json';

  let response: Response;
  const startedAt = performance.now();
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
      signal: options.signal,
      keepalive: options.keepalive,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(t("The server is unreachable. Check your connection."), 'network_error', 0);
  }
  // A real API round trip is the one honest speed sample the app gets on a browser
  // with no connection hint; it decides how heavy the next covers may be.
  if (response.ok) reportNetwork({ rtt: performance.now() - startedAt });

  if (response.status === 401) {
    const payload = await safeJson(response);
    const code = payload?.error?.code ?? '';
    if (!CREDENTIAL_REFUSALS.has(code) && !options._retried) {
      // The anonymous session expired: open a new one and repeat the call, once.
      storeSession(null);
      await ensureSession(true);
      return request<T>(method, path, body, { ...options, _retried: true });
    }
    if (code === 'auth_invalid') authInvalidHandler?.();
    throw new ApiError(payload?.error?.message ?? t("Sign in to continue."), code || 'unauthorized', 401);
  }

  if (response.status === 429) {
    const payload = await safeJson(response);
    const retryAfter = Number(response.headers.get('Retry-After') ?? payload?.error?.retry_after ?? 30);
    throw new ApiError(
      payload?.error?.message ?? t("Slow down a moment."),
      payload?.error?.code === 'account_locked' ? 'account_locked' : 'rate_limited',
      429,
      retryAfter,
    );
  }

  if (!response.ok) {
    const payload = await safeJson(response);
    const code = payload?.error?.code ?? 'request_failed';
    const message = payload?.error?.message ?? t("That request failed.");
    if (response.status >= 500) {
      console.warn(`[KYUM] API ${method} ${path} failed (${response.status} ${code}): ${message}`);
    }
    throw new ApiError(message, code, response.status);
  }

  reportSourceHeader(response.headers.get('x-auralis-source'));
  return absolutizeAssets((await response.json()) as T);
}

/** Absolute URL for a signed, relative stream path. */
export function absoluteStreamUrl(path: string): string {
  return path.startsWith('http') ? path : `${API_BASE}${path}`;
}

/**
 * The rung this connection should ask for. A slow connection never asks for high
 * quality: the extra bytes are exactly what it cannot carry. Turning high quality off
 * in settings pins every request to the low rung, which is what saves data.
 */
export function preferredQuality(): 'low' | 'high' {
  if (networkLevel() === 'slow') return 'low';
  return usePrefs.getState().highQuality ? 'high' : 'low';
}

/* ------------------------------------------------------------------ endpoints */
 
/** `&cursor=…` or nothing, encoded once so a base64 cursor survives the URL. */
function cursorOf(cursor?: string | null): string {
  return cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
}

// The genre list is a constant in the API; a tab that stays open all evening
// should not keep re-fetching it.
const GENRE_TTL_MS = 10 * 60_000;
let genreCache: { at: number; value: Promise<Genre[]> } | null = null;

function cachedGenres(): Promise<Genre[]> {
  const now = Date.now();
  if (genreCache && now - genreCache.at < GENRE_TTL_MS) return genreCache.value;
  const value = apiGet<Genre[]>('/api/v1/genres');
  genreCache = { at: now, value };
  value.catch(() => {
    genreCache = null;
  });
  return value;
}


export const api = {
  health: () => apiGet<Health>('/api/v1/healthz'),

  searchTracks: (q: string, cursor?: string | null, limit = 24, signal?: AbortSignal) =>
    apiGet<TrackList>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=tracks&limit=${limit}${cursorOf(cursor)}`,
      { signal },
    ),

  searchArtists: (q: string, cursor?: string | null, limit = 24) =>
    apiGet<ArtistList>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=artists&limit=${limit}${cursorOf(cursor)}`,
    ),

  searchPlaylists: (q: string, cursor?: string | null, limit = 24) =>
    apiGet<PlaylistList>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=playlists&limit=${limit}${cursorOf(cursor)}`,
    ),

  suggestions: (q: string, signal?: AbortSignal) =>
    apiGet<{ tracks: Track[]; artists: Artist[] }>(`/api/v1/search/suggest?q=${encodeURIComponent(q)}`, { signal }),

  track: (id: string) => listeningSnapshot(`auralis.track.v2.${id}`, () => apiGet<{ track: Track }>(`/api/v1/tracks/${id}`)),

  /** Tracks like this one. Pages through a pool of a couple of hundred; stop at `next_cursor === null`. */
  related: (id: string, limit = 12, cursor?: string | null, signal?: AbortSignal) =>
    apiGet<TrackList>(`/api/v1/tracks/${id}/related?limit=${limit}${cursorOf(cursor)}`, { signal }),
  waveform: (id: string) => apiGet<{ peaks: number[] }>(`/api/v1/tracks/${id}/waveform`),

  /** Several tracks by id in one request (a library, a playlist). The server accepts 60. */
  lookup: (ids: string[]) => apiPost<TrackList>('/api/v1/tracks/lookup', { ids: ids.slice(0, 60) }),

  artist: (id: string) => apiGet<Artist>(`/api/v1/artists/${id}`),
  artistTracks: (id: string, cursor?: string | null, limit = 24) =>
    apiGet<TrackList>(`/api/v1/artists/${id}/tracks?limit=${limit}${cursorOf(cursor)}`),

  playlist: (id: string) => apiGet<Playlist>(`/api/v1/playlists/${id}`),
  /** Music that goes with a playlist, deeper than the playlist itself. */
  playlistRelated: (id: string, limit = 24, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/playlists/${id}/related?limit=${limit}${cursorOf(cursor)}`),

  charts: (limit = 20, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/charts?limit=${limit}${cursorOf(cursor)}`),

  genres: () => cachedGenres(),
  genre: (slug: string, limit = 24, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/genres/${slug}?limit=${limit}${cursorOf(cursor)}`),

  /**
   * Interest-based picks. Seeds are track ids the listener finished, `genres`
   * are the slugs they keep coming back to, `exclude` is everything the library
   * already knows. A signed-in listener also brings the history the server stores.
   * The server filters, ranks and pages (`cursor`) so the payload stays small.
   */
  recommendations: (
    input: { seeds?: string[]; genres?: string[]; exclude?: string[]; limit?: number; cursor?: string | null },
    signal?: AbortSignal,
  ) => {
    const seeds = (input.seeds ?? []).slice(0, 6).join(',');
    const genres = (input.genres ?? []).slice(0, 3).join(',');
    const exclude = (input.exclude ?? []).slice(0, 120).join(',');
    const limit = input.limit ?? 24;
    return apiGet<TrackList>(
      `/api/v1/recommendations?seeds=${encodeURIComponent(seeds)}&genres=${encodeURIComponent(genres)}&exclude=${encodeURIComponent(exclude)}&limit=${limit}${cursorOf(input.cursor)}`,
      { signal },
    );
  },

  /**
   * A playback URL. The quality rung follows the connection unless the listener
   * chose one: `auto` sends what the network profile asked for in a header.
   */
  resolve: (id: string, quality?: 'low' | 'high' | 'auto') =>
    apiGet<StreamTicket>(
      `/api/v1/resolve/${id}?quality=${quality ?? 'auto'}`,
      quality === undefined ? { headers: { 'X-Auralis-Quality': preferredQuality() } } : undefined,
    ),
  prefetch: (id: string) => apiPost<{ status: string }>(`/api/v1/prefetch/${id}`).catch(() => ({ status: 'skipped' })),
  streamStatus: (id: string) => apiGet<{ state: string; available_bytes: number; total_bytes: number }>(`/api/v1/stream/${id}/status`),

  catalogDiagnostics: () => apiGet<CatalogDiagnostics>('/api/v1/diagnostics/catalog'),

  lyrics: (id: string) => apiGet<Lyrics>(`/api/v1/lyrics/${id}`),

  recognize: (blob: Blob) => apiPost<RecognitionResponse>('/api/v1/recognize', blob, {}),

  /** 90 days of uptime, response times and incidents. Public: needs no session. */
  uptime: (signal?: AbortSignal) => apiPublicGet<UptimeSnapshot>('/api/v1/uptime?measured=1', { signal }),

  /* ------------------------------------------------------------------ accounts */
  register: (email: string, password: string, display_name?: string, terms_accepted?: boolean) =>
    apiPost<AuthResponse>(display_name === undefined ? '/api/v1/auth/register' : '/api/v1/auth/register-v2', { email, password, display_name, terms_accepted }),
  login: (email: string, password: string) =>
    apiPost<AuthResponse>('/api/v1/auth/login', { email, password }),
  logout: () => apiPost<{ ok: boolean }>('/api/v1/auth/logout'),
  accountState: (version?: number) => apiGet<Documents>(`/api/v1/me/state${version === undefined ? '' : `?version=${version}`}`),
  patchState: (changes: Documents) => apiPatch<Documents>('/api/v1/me/state', { changes }),
  feed: (refresh = false) => refresh ? apiPost<TrackList>('/api/v1/me/feed/refresh') : apiGet<TrackList>('/api/v1/me/feed'),
  me: () => apiGet<MeResponse>('/api/v1/me'),
  updateProfile: (patch: { display_name?: string; avatar_seed?: string }) =>
    apiPatch<AccountUser>('/api/v1/me', patch),
  /** Upload a profile photo. `crop` is the square framed in the editor, as fractions. */
  uploadPhoto: (file: Blob, crop: { x: number; y: number; side: number }) => {
    const form = new FormData();
    form.append('file', file, file instanceof File ? file.name : 'photo.jpg');
    form.append('x', String(crop.x));
    form.append('y', String(crop.y));
    form.append('side', String(crop.side));
    return apiUpload<AccountUser>('/api/v1/me/photo', form);
  },
  /** Remove the uploaded photo; the generated avatar comes back. */
  deletePhoto: () => apiDelete<AccountUser>('/api/v1/me/photo'),
  /** Upload a playlist cover or image, returning its hosted URL. */
  uploadMediaImage: (file: Blob) => {
    const form = new FormData();
    form.append('file', file, file instanceof File ? file.name : 'cover.jpg');
    return apiUpload<{ url: string }>('/api/v1/media/image', form);
  },
  /** Erase the account and everything stored with it. The password is asked for again. */
  deleteAccount: (password: string) => apiPost<{ ok: boolean }>('/api/v1/me/delete', { password }),
  /** Listening history, playback time, likes and searches, up to 100 per call. */
  sendEvents: (events: AccountEvent[], options: { keepalive?: boolean } = {}) =>
    apiPost<{ plays: number; likes: number; searches: number; skipped: number }>(
      '/api/v1/me/events',
      { events: events.slice(0, 100) },
      options,
    ),
  /** Merge this browser's library into the account (a union; nothing is deleted). */
  sync: (snapshot: { likes: { id: string; at: number }[]; history: { id: string; at: number }[]; searches: string[] }) =>
    apiPost<AccountLibrary>('/api/v1/me/sync', snapshot),

  /* ------------------------------------------------------------------ social */
  searchUsers: (q: string, limit = 20) =>
    apiGet<{ items: Array<{ id: string; display_name: string; avatar_url: string; has_photo: boolean; is_following: boolean }> }>(
      `/api/v1/users/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),
  followUser: (id: string) => apiPost<{ ok: boolean; following: boolean; followers: number }>(`/api/v1/users/${encodeURIComponent(id)}/follow`),
  unfollowUser: (id: string) => apiDelete<{ ok: boolean; following: boolean; followers: number }>(`/api/v1/users/${encodeURIComponent(id)}/follow`),
  followState: (id: string) => apiGet<{ is_following: boolean; followers: number; following: number }>(`/api/v1/users/${encodeURIComponent(id)}/follow-state`),
  followers: (id: string, limit = 50) => apiGet<{ items: any[] }>(`/api/v1/users/${encodeURIComponent(id)}/followers?limit=${limit}`),
  following: (id: string, limit = 50) => apiGet<{ items: any[] }>(`/api/v1/users/${encodeURIComponent(id)}/following?limit=${limit}`),
  followArtist: (id: string) => apiPost<{ ok: boolean; following: boolean; followers: number }>(`/api/v1/artists/${encodeURIComponent(id)}/follow`),
  unfollowArtist: (id: string) => apiDelete<{ ok: boolean; following: boolean; followers: number }>(`/api/v1/artists/${encodeURIComponent(id)}/follow`),
  artistFollowState: (id: string) => apiGet<{ is_following: boolean; followers: number; following: number }>(`/api/v1/artists/${encodeURIComponent(id)}/follow-state`),

  /* ------------------------------------------------------------------ direct messages */
  dmConversations: () => apiGet<{ items: any[] }>('/api/v1/dm/conversations'),
  dmOpen: (otherUserId: string) => apiPost<any>(`/api/v1/dm/conversations/with/${encodeURIComponent(otherUserId)}`),
  dmMessages: (conversationId: string, before?: number) =>
    apiGet<{ items: any[] }>(`/api/v1/dm/conversations/${encodeURIComponent(conversationId)}/messages${before ? `?before=${before}` : ''}`),
  dmSend: (conversationId: string, body: { kind: 'text' | 'track'; body?: string; track_id?: string }) =>
    apiPost<{ ok: boolean; message: any }>(`/api/v1/dm/conversations/${encodeURIComponent(conversationId)}/messages`, body),
  dmSendMedia: (conversationId: string, kind: 'image' | 'audio', file: Blob) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file, file instanceof File ? file.name : (kind === 'image' ? 'image.jpg' : 'voice.webm'));
    return apiUpload<{ ok: boolean; message: any }>(`/api/v1/dm/conversations/${encodeURIComponent(conversationId)}/media`, form);
  },
  dmRead: (conversationId: string) => apiPost<{ ok: boolean }>(`/api/v1/dm/conversations/${encodeURIComponent(conversationId)}/read`),
};

export { API_BASE, TURNSTILE_KEY };
