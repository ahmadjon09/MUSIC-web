// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeNetwork, json, problem } from './fake-network';

async function fresh() {
  vi.resetModules();
  return import('../src/lib/api');
}

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('which calls carry the account token', () => {
  it('sends it only where the answer can be personal, so the shared cache keeps working for catalogue calls', async () => {
    const { carriesAccountToken } = await fresh();
    for (const path of ['/api/v1/auth/login', '/api/v1/me', '/api/v1/admin/dashboard', '/api/v1/admin/users', '/api/v1/me/events', '/api/v1/recommendations?seeds=a', '/api/v1/media/image', '/api/v1/dm/threads']) {
      expect(carriesAccountToken(path), path).toBe(true);
    }
    for (const path of ['/api/v1/charts', '/api/v1/search?q=a', '/api/v1/tracks/p1', '/api/v1/resolve/p1', '/api/v1/uptime', '/api/v1/art/p1']) {
      expect(carriesAccountToken(path), path).toBe(false);
    }
  });

  it('adds X-Auth-Token to account calls and never to catalogue calls', async () => {
    const net = fakeNetwork({ 'GET /api/v1/me': json({ ok: 1 }), 'GET /api/v1/charts': json({ items: [], next_cursor: null }) });
    const { api, setAuthToken } = await fresh();
    setAuthToken('acct-token');
    await api.me();
    await api.charts();
    expect(net.to('/api/v1/me')[0]!.headers['x-auth-token']).toBe('acct-token');
    expect(net.to('/api/v1/charts')[0]!.headers['x-auth-token']).toBeUndefined();
    expect(net.to('/api/v1/charts')[0]!.headers['x-session-token']).toMatch(/^session-/);
  });
});

describe('401: a lapsed session is not a refused password', () => {
  it('opens a new session and repeats the call once when the anonymous session lapsed', async () => {
    let attempts = 0;
    const net = fakeNetwork({
      'GET /api/v1/charts': () => (attempts++ === 0 ? problem(401, 'session_invalid') : json({ items: [], next_cursor: null })),
    });
    const { api } = await fresh();
    await expect(api.charts()).resolves.toEqual({ items: [], next_cursor: null });
    expect(net.to('/api/v1/session')).toHaveLength(2); // the original and the refresh
    expect(net.to('/api/v1/charts')).toHaveLength(2);
  });

  it('does not touch the session, or repeat the call, when the credentials were refused', async () => {
    const net = fakeNetwork({ 'POST /api/v1/auth/login': problem(401, 'invalid_credentials', 'No.') });
    const { api } = await fresh();
    await expect(api.login('a@b.co', 'wrong')).rejects.toMatchObject({ code: 'invalid_credentials', status: 401, isAccountError: true });
    expect(net.to('/api/v1/session')).toHaveLength(1);
    expect(net.to('/api/v1/auth/login')).toHaveLength(1);
  });

  it('tells the app when the stored account token stopped working', async () => {
    fakeNetwork({ 'GET /api/v1/me': problem(401, 'auth_invalid') });
    const { api, onAuthInvalid, setAuthToken } = await fresh();
    const handler = vi.fn();
    onAuthInvalid(handler);
    setAuthToken('old');
    await expect(api.me()).rejects.toMatchObject({ code: 'auth_invalid' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('gives up after one refresh instead of looping', async () => {
    const net = fakeNetwork({ 'GET /api/v1/charts': problem(401, 'session_invalid') });
    const { api } = await fresh();
    await expect(api.charts()).rejects.toMatchObject({ status: 401 });
    expect(net.to('/api/v1/charts')).toHaveLength(2);
  });
});

describe('failures become typed errors', () => {
  it('reports rate limiting with how long to wait', async () => {
    fakeNetwork({ 'GET /api/v1/charts': problem(429, 'rate_limited', 'Slow.', { 'Retry-After': '17' }) });
    const { api } = await fresh();
    await expect(api.charts()).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfter: 17 });
  });

  it('reports an account lockout as such', async () => {
    fakeNetwork({ 'POST /api/v1/auth/login': problem(429, 'account_locked', 'Locked.', { 'Retry-After': '600' }) });
    const { api } = await fresh();
    await expect(api.login('a@b.co', 'x')).rejects.toMatchObject({ code: 'account_locked', retryAfter: 600 });
  });

  it('turns a network failure into network_error', async () => {
    const { api } = await fresh();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    sessionStorage.setItem('auralis.session.v1', JSON.stringify({ token: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
    await expect(api.charts()).rejects.toMatchObject({ code: 'network_error', status: 0 });
  });

  it('lets an aborted request abort quietly', async () => {
    const { api } = await fresh();
    sessionStorage.setItem('auralis.session.v1', JSON.stringify({ token: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }));
    await expect(api.charts()).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('the public status read', () => {
  it('works without a session, because the page that reports an outage must work during one', async () => {
    const net = fakeNetwork({ 'GET /api/v1/uptime': json({ generated_at: 1, retention_days: 90, overall: { state: 'ok', message: 'ok', uptime_90d: 100 }, components: [], incidents: [] }) });
    const { api } = await fresh();
    await api.uptime();
    expect(net.to('/api/v1/session')).toHaveLength(0);
    expect(net.to('/api/v1/uptime')[0]!.headers['x-session-token']).toBeUndefined();
  });

  it('is typed as a failure, not an exception with details, when the status read fails', async () => {
    fakeNetwork({ 'GET /api/v1/uptime': new Response('boom', { status: 502 }) });
    const { api } = await fresh();
    await expect(api.uptime()).rejects.toMatchObject({ status: 502, code: 'request_failed' });
  });
});

describe('request bodies', () => {
  it('sends only the email and password to register', async () => {
    const net = fakeNetwork({ 'POST /api/v1/auth/register': json({ token: 't', expires_at: 1, user: { id: 'u1' } }) });
    const { api } = await fresh();
    await api.register('ada@example.com', 'correct horse battery');
    expect(net.to('/api/v1/auth/register')[0]!.body).toEqual({ email: 'ada@example.com', password: 'correct horse battery' });
  });

  it('caps a batch of events at what the server accepts', async () => {
    const net = fakeNetwork({ 'POST /api/v1/me/events': json({ plays: 0, likes: 0, searches: 0, skipped: 0 }) });
    const { api } = await fresh();
    const events = Array.from({ length: 150 }, (_, i) => ({ type: 'like' as const, track_id: `t${i}`, at: 1 }));
    await api.sendEvents(events);
    expect((net.to('/api/v1/me/events')[0]!.body as { events: unknown[] }).events).toHaveLength(100);
  });

  it('looks tracks up in batches of at most 60 ids', async () => {
    const net = fakeNetwork({ 'POST /api/v1/tracks/lookup': json({ items: [], next_cursor: null }) });
    const { api } = await fresh();
    await api.lookup(Array.from({ length: 90 }, (_, i) => `t${i}`));
    expect((net.to('/api/v1/tracks/lookup')[0]!.body as { ids: string[] }).ids).toHaveLength(60);
  });
});

describe('console diagnostics on degraded sources', () => {
  it('logs a console warning when x-auralis-source reports a degraded primary catalogue', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fakeNetwork({
        'GET /api/v1/search': json(
          { items: [], next_cursor: null, total: 0 },
          { headers: { 'content-type': 'application/json', 'X-Auralis-Source': 'primary=geo_blocked;discovery=ok' } },
        ),
      });
      const { api } = await fresh();
      await api.searchTracks('aurora');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Primary audio catalogue is geo_blocked'));
    } finally {
      warn.mockRestore();
    }
  });
});

