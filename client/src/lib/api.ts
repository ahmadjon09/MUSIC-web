/**
 * API client: one place that knows about sessions, signed stream URLs,
 * retries, cancellation and the error envelope.
 *
 * The session token is fetched once and reused; it is refreshed transparently
 * when the server says it expired, so a listener who leaves a tab open all day
 * never sees an error.
 */

import type {
  Artist,
  ArtistList,
  CatalogDiagnostics,
  Genre,
  Health,
  Lyrics,
  Playlist,
  PlaylistList,
  RecognitionResponse,
  ServiceStatus,
  Session,
  StreamTicket,
  Track,
  TrackList,
  TrackList as _TrackList,
} from './types';

/**
 * Origin the browser calls.
 *
 * Empty string means "same origin": requests go to /api/v1/... and are proxied by
 * the app (see src/pages/api/[...path].ts). That is the local-preview and
 * single-origin-demo case. In production this is the Space origin set in
 * PUBLIC_API_BASE and the API answers CORS directly.
 */
const API_BASE = (import.meta.env.PUBLIC_API_BASE ?? '').replace(/\/$/, '');
const TURNSTILE_KEY = (import.meta.env.PUBLIC_TURNSTILE_SITE_KEY || '').trim();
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

  get isAuthError(): boolean {
    return this.code === 'session_required' || this.code === 'session_invalid';
  }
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
        payload?.error?.message ?? 'Could not open a session.',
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
  /**
   * Skip the session handshake. Only for endpoints that are deliberately public
   * (the status page): a health check that cannot run because sessions are down
   * would report the one outage it exists to describe.
   */
  anonymous?: boolean;
  /** Internal: prevents infinite refresh loops. */
  _retried?: boolean;
}

export async function apiGet<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>('GET', path, undefined, options);
}

export async function apiPost<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>('POST', path, body, options);
}

async function request<T>(
  method: string,
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (!options.anonymous) {
    const { token } = await ensureSession();
    headers['X-Session-Token'] = token;
  }
  if (body !== undefined && !(body instanceof Blob)) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('The server is unreachable. Check your connection.', 'network_error', 0);
  }

  if (response.status === 401 && !options._retried && !options.anonymous) {
    storeSession(null);
    await ensureSession(true);
    return request<T>(method, path, body, { ...options, _retried: true });
  }

  if (response.status === 429) {
    const payload = await safeJson(response);
    throw new ApiError(
      payload?.error?.message ?? 'Slow down a moment.',
      'rate_limited',
      429,
      Number(response.headers.get('Retry-After') ?? payload?.error?.retry_after ?? 30),
    );
  }

  if (!response.ok) {
    const payload = await safeJson(response);
    throw new ApiError(
      payload?.error?.message ?? 'That request failed.',
      payload?.error?.code ?? 'request_failed',
      response.status,
    );
  }

  return (await response.json()) as T;
}

/** Absolute URL for a signed, relative stream path. */
export function absoluteStreamUrl(path: string): string {
  return path.startsWith('http') ? path : `${API_BASE}${path}`;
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
  status: () => apiGet<ServiceStatus>('/api/v1/status', { anonymous: true }),

  searchTracks: (q: string, cursor?: string | null, limit = 24, signal?: AbortSignal) =>
    apiGet<TrackList>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=tracks&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`,
      { signal },
    ),

  searchArtists: (q: string, cursor?: string | null, limit = 24) =>
    apiGet<ArtistList>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=artists&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`,
    ),

  searchPlaylists: (q: string, cursor?: string | null, limit = 24) =>
    apiGet<PlaylistList>(
      `/api/v1/search?q=${encodeURIComponent(q)}&type=playlists&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`,
    ),

  suggestions: (q: string, signal?: AbortSignal) =>
    apiGet<{ tracks: Track[]; artists: Artist[] }>(`/api/v1/search/suggest?q=${encodeURIComponent(q)}`, { signal }),

  track: (id: string) => apiGet<{ track: Track }>(`/api/v1/tracks/${id}`),
  related: (id: string, limit = 12) => apiGet<TrackList>(`/api/v1/tracks/${id}/related?limit=${limit}`),
  waveform: (id: string) => apiGet<{ peaks: number[] }>(`/api/v1/tracks/${id}/waveform`),

  artist: (id: string) => apiGet<Artist>(`/api/v1/artists/${id}`),
  artistTracks: (id: string, cursor?: string | null, limit = 24) =>
    apiGet<TrackList>(`/api/v1/artists/${id}/tracks?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`),

  playlist: (id: string) => apiGet<Playlist>(`/api/v1/playlists/${id}`),

  charts: (limit = 20, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/charts?limit=${limit}${cursorOf(cursor)}`),

  genres: () => cachedGenres(),
  genre: (slug: string, limit = 24, cursor?: string | null) =>
    apiGet<TrackList>(`/api/v1/genres/${slug}?limit=${limit}${cursorOf(cursor)}`),

  /**
   * Interest-based picks. Seeds are track ids the listener finished, `genres`
   * are the slugs they keep coming back to, `exclude` is everything the library
   * already knows — the server filters it out so the payload stays small.
   */
  recommendations: (
    input: { seeds?: string[]; genres?: string[]; exclude?: string[]; limit?: number },
    signal?: AbortSignal,
  ) => {
    const seeds = (input.seeds ?? []).slice(0, 4).join(',');
    const genres = (input.genres ?? []).slice(0, 3).join(',');
    const exclude = (input.exclude ?? []).slice(0, 120).join(',');
    const limit = input.limit ?? 24;
    return apiGet<TrackList>(
      `/api/v1/recommendations?seeds=${encodeURIComponent(seeds)}&genres=${encodeURIComponent(genres)}&exclude=${encodeURIComponent(exclude)}&limit=${limit}`,
      { signal },
    );
  },

  resolve: (id: string) => apiGet<StreamTicket>(`/api/v1/resolve/${id}`),
  prefetch: (id: string) => apiPost<{ status: string }>(`/api/v1/prefetch/${id}`).catch(() => ({ status: 'skipped' })),
  streamStatus: (id: string) => apiGet<{ state: string; available_bytes: number; total_bytes: number }>(`/api/v1/stream/${id}/status`),

  catalogDiagnostics: () => apiGet<CatalogDiagnostics>('/api/v1/diagnostics/catalog'),

  lyrics: (id: string) => apiGet<Lyrics>(`/api/v1/lyrics/${id}`),

  recognize: (blob: Blob) =>
    apiPost<RecognitionResponse>('/api/v1/recognize', blob, {}),
};

export { API_BASE, TURNSTILE_KEY };
