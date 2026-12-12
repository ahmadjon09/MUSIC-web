import { isId, isOwner, type AuthResponse, type Quality, type Session, type StreamTicket } from './model';

export const SITE = 'https://kyum.uz';
const SPACE = 'https://ahmadjon09-jdsa8d.hf.space';
// A browser preview is served beside the repository's test API. Android always uses HTTPS.
const web = process.env.EXPO_OS === 'web';
export const mediaHeaders: Record<string, string> = web ? {} : { Origin: SITE };

export class ApiError extends Error {
  constructor(readonly code: string, readonly status = 0) { super(code); }
  get accountInvalid() { return ['auth_required', 'auth_invalid', 'account_banned'].includes(this.code); }
}

type Options = {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  clip?: { bytes: ArrayBuffer; mime: string };
  auth?: string;
  device?: string;
  signal?: AbortSignal;
};

function abort() { return new ApiError('cancelled'); }

export class MusicAPI {
  private session: Session | null = null;
  private opening?: Promise<Session>;
  // `fetch` must be called with the global receiver: extracting it and calling it as a method
  // of this class throws "Illegal invocation" in browsers.
  private readonly fetcher: typeof fetch;
  constructor(readonly base: string, fetcher: typeof fetch = (...args) => globalThis.fetch(...args)) {
    if (base && !/^https:\/\/[a-z\d.-]+(:\d+)?$/i.test(base)) throw new ApiError('invalid_origin');
    this.fetcher = fetcher;
  }

  private async send<T>(path: string, options: Options, token?: string): Promise<T> {
    const { auth, device, body, clip, signal, method = 'GET' } = options;
    if (!/^\/[a-z]/.test(path) || path.split('?')[0].includes('..')) throw new ApiError('invalid_path');
    if (auth && !/^\/(me(\/|\?|$)|auth\/logout$|recommendations\?)/.test(path)) throw new ApiError('invalid_scope');
    if (signal?.aborted) throw abort();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel);
    const timeout = setTimeout(cancel, clip ? 45_000 : 25_000);
    try {
      const response = await this.fetcher(`${this.base}/api/v1${path}`, {
        method, signal: controller.signal, credentials: 'omit', redirect: 'error',
        headers: {
          ...mediaHeaders, Accept: 'application/json',
          ...(token && { 'X-Session-Token': token }),
          ...(auth && { 'X-Auth-Token': auth, 'Cache-Control': 'no-store' }),
          ...(device && { 'X-Device-Id': device }),
          ...(method !== 'GET' && { 'Content-Type': clip?.mime ?? 'application/json' }),
        },
        body: clip?.bytes ?? (method !== 'GET' ? JSON.stringify(body ?? {}) : undefined),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data === null) throw new ApiError(data?.error?.code || 'service_error', response.status);
      return data as T;
    } catch (err) {
      if (signal?.aborted) throw abort();
      throw err instanceof ApiError ? err : new ApiError('connection');
    } finally {
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timeout);
    }
  }

  private getSession(): Promise<Session> {
    if (this.session && this.session.expires_at * 1000 > Date.now() + 30_000) return Promise.resolve(this.session);
    // Don't attach a screen's AbortSignal to the shared handshake.
    return this.opening ??= this.send<Session>('/session', { method: 'POST' }).then(session => {
      if (!session.token || !session.expires_at) throw new ApiError('bad_session');
      this.session = session;
      return session;
    }).finally(() => { this.opening = undefined; });
  }

  async request<T>(path: string, options: Options = {}): Promise<T> {
    const session = await this.getSession();
    try {
      return await this.send<T>(path, options, session.token);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401 || !['session_invalid', 'session_required'].includes(e.code)) throw e;
      if (session === this.session) this.session = null;
      if (options.signal?.aborted) throw abort();
      return this.send<T>(path, options, (await this.getSession()).token);
    }
  }

  async signIn(email: string, password: string, device: string, registration?: { name: string; consent: boolean }) {
    const body = { email: email.trim(), password, ...(registration && {
      display_name: registration.name.trim(), terms_accepted: registration.consent,
    }) };
    const result = await this.request<AuthResponse>(registration ? '/auth/register-v2' : '/auth/login', { method: 'POST', device, body });
    if (!result.token || !isOwner(result.user?.id) || result.user.id === 'guest') throw new ApiError('bad_account');
    return result;
  }

  async media(id: string, kind: 'stream' | 'download', quality: Quality, signal?: AbortSignal) {
    if (!isId(id)) throw new ApiError('invalid_id');
    const ticket = await this.request<StreamTicket>(`/resolve/${id}?quality=${quality}`, { signal });
    const path = kind === 'stream' ? ticket.stream_url : ticket.download_url;
    // A signed path may never switch hosts, pick a different recording or open a local file.
    if (ticket.track_id !== id || typeof path !== 'string' || !path.startsWith(`/api/v1/${kind}/${id}?`)
        || !/[?&]sig=[\w-]+/.test(path) || /[\s#\\]/.test(path)) throw new ApiError('invalid_ticket');
    return this.base + path;
  }

  cover(id: string, size: 'sm' | 'md' | 'lg') {
    return isId(id) ? `${this.base}/api/v1/art/${id}?s=${size}&fallback=0` : undefined;
  }
}

export const api = new MusicAPI(web ? '' : (process.env.EXPO_PUBLIC_API_BASE || SPACE).replace(/\/$/, ''));
