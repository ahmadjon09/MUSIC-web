// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeNetwork, json, problem } from './fake-network';
import { makeTrack } from './helpers';

const FUTURE = Math.floor(Date.now() / 1000) + 30 * 86400;
const USER = { id: 'u_ada', email: 'ada.lovelace@example.com', display_name: 'ada.lovelace', avatar_url: '/api/v1/avatar/abc.svg', created_at: 1_700_000_000 };
const AUTH = { token: 'ACCOUNT-TOKEN', expires_at: FUTURE, user: USER };
const LIBRARY = {
  likes: [{ id: 'srv-like', at: 1_700_000_000 }],
  history: [{ id: 'srv-play', at: 1_700_000_500, listened_ms: 120_000 }],
  searches: [{ q: 'jazz', count: 2 }],
  stats: { plays: 3, listened_minutes: 12, likes: 1 },
};

/** A fresh copy of every module, so no state leaks between tests. */
async function load() {
  vi.resetModules();
  const api = await import('../src/lib/api');
  const account = await import('../src/stores/account');
  const library = await import('../src/stores/library');
  const outbox = await import('../src/lib/outbox');
  return { api, ...account, ...library, ...outbox };
}

function happyNetwork() {
  return fakeNetwork({
    'POST /api/v1/auth/register': json(AUTH),
    'POST /api/v1/auth/login': json(AUTH),
    'POST /api/v1/auth/logout': json({ ok: true }),
    'POST /api/v1/me/sync': json(LIBRARY),
    'GET /api/v1/me': json({ user: USER, library: LIBRARY }),
    'POST /api/v1/me/events': json({ plays: 1, likes: 0, searches: 0, skipped: 0 }),
    'POST /api/v1/tracks/lookup': (call) => json({ items: (call.body as { ids: string[] }).ids.map((id) => makeTrack(id)), next_cursor: null }),
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('signing up', () => {
  it('signs in at once, with nothing but an email and password, and remembers the listener', async () => {
    const net = happyNetwork();
    const m = await load();
    await m.useAccount.getState().register('  ada.lovelace@example.com ', 'correct horse battery');
    const s = m.useAccount.getState();
    expect(s.status).toBe('in');
    expect(s.user).toMatchObject({ display_name: 'ada.lovelace' });
    expect(net.to('/api/v1/auth/register')[0]!.body).toEqual({ email: 'ada.lovelace@example.com', password: 'correct horse battery' });
    expect(m.api.getAuthToken()).toBe('ACCOUNT-TOKEN');
    expect(m.api.getAccountId()).toBe('u_ada');
    expect(JSON.parse(localStorage.getItem('auralis.account.v1')!)).toMatchObject({ token: 'ACCOUNT-TOKEN', user: { id: 'u_ada' } });
  });

  it('merges both libraries: this browser goes up, the account comes down', async () => {
    const net = happyNetwork();
    const m = await load();
    m.useLibrary.getState().hydrate();
    m.useLibrary.getState().toggleLike(makeTrack('local-like'));
    m.useLibrary.getState().recordPlay(makeTrack('local-play'));
    await m.useAccount.getState().login('ada.lovelace@example.com', 'correct horse battery');

    const sent = net.to('/api/v1/me/sync')[0]!.body as { likes: { id: string }[]; history: { id: string }[] };
    expect(sent.likes.map((l) => l.id)).toEqual(['local-like']);
    expect(sent.history.map((h) => h.id)).toEqual(['local-play']);

    const lib = m.useLibrary.getState();
    expect(Object.keys(lib.liked).sort()).toEqual(['local-like', 'srv-like']);
    expect(lib.likedAt['srv-like']).toBe(1_700_000_000_000); // the account stores seconds, the browser milliseconds
    expect(lib.history.map((h) => h.id)).toEqual(expect.arrayContaining(['local-play', 'srv-play']));
    expect(lib.searches).toContain('jazz');
    expect(m.useAccount.getState().stats).toEqual(LIBRARY.stats);
  });

  it('still signs the listener in when the merge cannot happen (offline, or the API is waking)', async () => {
    const net = happyNetwork();
    net.set('POST /api/v1/me/sync', problem(503, 'upstream_unreachable'));
    const m = await load();
    await m.useAccount.getState().login('ada.lovelace@example.com', 'correct horse battery');
    expect(m.useAccount.getState().status).toBe('in');
  });

  it('clears personal picks so they are recomputed for this account', async () => {
    happyNetwork();
    const m = await load();
    localStorage.setItem('auralis.picks.v1', JSON.stringify({ at: Date.now(), value: ['stale'] }));
    await m.useAccount.getState().login('ada.lovelace@example.com', 'correct horse battery');
    expect(localStorage.getItem('auralis.picks.v1')).toBeNull();
  });
});

describe('failing to sign in', () => {
  it.each([
    ['invalid_credentials', 401, /don't match/],
    ['email_taken', 409, /already has an account/],
  ])('explains %s in plain words and stays signed out', async (code, status, copy) => {
    const net = happyNetwork();
    net.set('POST /api/v1/auth/login', problem(status, code, 'raw server text with detail: x=1'));
    const m = await load();
    const error = await m.useAccount.getState().login('a@b.co', 'password!!').catch((e) => e);
    expect(error).toBeInstanceOf(m.AccountFormError);
    expect(error.message).toMatch(copy);
    expect(error.message).not.toContain('x=1');
    expect(m.useAccount.getState()).toMatchObject({ status: 'out', user: null });
    expect(m.api.getAuthToken()).toBeNull();
    expect(localStorage.getItem('auralis.account.v1')).toBeNull();
  });

  it('says how long a lockout lasts', async () => {
    const m = await load();
    const { ApiError } = m.api;
    expect(m.friendlyAuthError(new ApiError('x', 'account_locked', 429, 600)).message).toMatch(/10 minutes/);
    expect(m.friendlyAuthError(new ApiError('x', 'account_locked', 429, 30)).message).toMatch(/1 minute\b/);
  });

  it('shows the API’s own validation sentences, and nothing else it says', async () => {
    const m = await load();
    const { ApiError } = m.api;
    const email = m.friendlyAuthError(new ApiError('Enter a valid email address.', 'invalid_request', 400));
    expect(email.message).toBe('Enter a valid email address.');
    expect(email.field).toBe('email');
    expect(m.friendlyAuthError(new ApiError('Use a password of 8 to 128 characters.', 'invalid_request', 400)).field).toBe('password');
    // A dump from a framework is not for people.
    const dump = m.friendlyAuthError(new ApiError('[{"type":"extra_forbidden","loc":["body","name"]}]', 'invalid_request', 400));
    expect(dump.message).toMatch(/try again in a moment/i);
    expect(dump.message).not.toContain('extra_forbidden');
    expect(m.friendlyAuthError(new Error('TypeError: x is not a function')).message).toMatch(/try again in a moment/i);
    expect(m.friendlyAuthError(new ApiError('x', 'network_error', 0)).message).toMatch(/offline/i);
  });
});

describe('coming back', () => {
  it('restores a stored session and refreshes quietly in the background', async () => {
    const net = happyNetwork();
    localStorage.setItem('auralis.account.v1', JSON.stringify(AUTH));
    const m = await load();
    m.useAccount.getState().hydrate();
    expect(m.useAccount.getState()).toMatchObject({ status: 'in', user: { id: 'u_ada' } });
    expect(m.api.getAuthToken()).toBe('ACCOUNT-TOKEN');
    await vi.waitFor(() => expect(net.to('/api/v1/me')).toHaveLength(1), { timeout: 3000 });
    await vi.waitFor(() => expect(m.useAccount.getState().stats).toEqual(LIBRARY.stats));
  });

  it('ignores an expired, corrupt or unrecognisable stored session', async () => {
    for (const stored of [JSON.stringify({ ...AUTH, expires_at: 5 }), '{not json', JSON.stringify({ token: 1 })]) {
      localStorage.setItem('auralis.account.v1', stored);
      const m = await load();
      m.useAccount.getState().hydrate();
      expect(m.useAccount.getState().status).toBe('out');
      expect(localStorage.getItem('auralis.account.v1')).toBeNull();
    }
  });

  it('signs out locally when the server says the token no longer works', async () => {
    const net = happyNetwork();
    net.set('GET /api/v1/me', problem(401, 'auth_invalid'));
    localStorage.setItem('auralis.account.v1', JSON.stringify(AUTH));
    const m = await load();
    m.useAccount.getState().hydrate();
    await vi.waitFor(() => expect(m.useAccount.getState().status).toBe('out'), { timeout: 3000 });
    expect(localStorage.getItem('auralis.account.v1')).toBeNull();
    expect(m.api.getAuthToken()).toBeNull();
  });
});

describe('signing out', () => {
  async function signedIn() {
    const net = happyNetwork();
    const m = await load();
    m.useLibrary.getState().hydrate();
    await m.useAccount.getState().login('ada.lovelace@example.com', 'correct horse battery');
    return { net, m };
  }

  it('delivers what was still queued, then drops the token and the queue', async () => {
    const { net, m } = await signedIn();
    m.useLibrary.getState().toggleLike(makeTrack('liked-just-now'));
    expect(m.outbox.size).toBe(1);
    await m.useAccount.getState().logout();
    const events = net.to('/api/v1/me/events');
    expect(events).toHaveLength(1);
    expect(net.to('/api/v1/auth/logout')).toHaveLength(1);
    expect(m.useAccount.getState()).toMatchObject({ status: 'out', user: null });
    expect(m.api.getAuthToken()).toBeNull();
    expect(m.outbox.size).toBe(0);
    expect(localStorage.getItem('auralis.account.v1')).toBeNull();
  });

  it('keeps this device’s library by default, and removes it when asked', async () => {
    const { m } = await signedIn();
    expect(Object.keys(m.useLibrary.getState().liked)).toContain('srv-like');
    await m.useAccount.getState().logout();
    expect(Object.keys(m.useLibrary.getState().liked)).toContain('srv-like');

    const second = await signedIn();
    await second.m.useAccount.getState().logout({ wipeDevice: true });
    expect(second.m.useLibrary.getState().liked).toEqual({});
  });

  it('signs out even when the server cannot be reached', async () => {
    const { net, m } = await signedIn();
    net.set('POST /api/v1/auth/logout', problem(502, 'upstream_unreachable'));
    await m.useAccount.getState().logout();
    expect(m.useAccount.getState().status).toBe('out');
  });
});

describe('deleting the account', () => {
  async function signedIn() {
    const net = happyNetwork();
    net.set('POST /api/v1/me/delete', json({ ok: true }));
    const m = await load();
    m.useLibrary.getState().hydrate();
    await m.useAccount.getState().login('ada.lovelace@example.com', 'correct horse battery');
    return { net, m };
  }

  it('asks the server with the password, then signs out here', async () => {
    const { net, m } = await signedIn();
    await m.useAccount.getState().deleteAccount('correct horse battery');
    expect(net.to('/api/v1/me/delete')[0]!.body).toEqual({ password: 'correct horse battery' });
    expect(net.to('/api/v1/me/delete')[0]!.headers['x-auth-token']).toBe('ACCOUNT-TOKEN');
    expect(m.useAccount.getState()).toMatchObject({ status: 'out', user: null });
    expect(m.api.getAuthToken()).toBeNull();
    expect(localStorage.getItem('auralis.account.v1')).toBeNull();
  });

  it('stays signed in, and says plainly what was wrong, when the password is not right', async () => {
    const { net, m } = await signedIn();
    net.set('POST /api/v1/me/delete', problem(401, 'invalid_credentials', 'raw detail'));
    const error = await m.useAccount.getState().deleteAccount('wrong').catch((e) => e);
    expect(error).toBeInstanceOf(m.AccountFormError);
    expect(error.message).toBe("That password isn't right.");
    expect(m.useAccount.getState().status).toBe('in');
    expect(m.api.getAuthToken()).toBe('ACCOUNT-TOKEN');
  });

  it('reports a lockout as one', async () => {
    const { net, m } = await signedIn();
    net.set('POST /api/v1/me/delete', problem(429, 'account_locked', 'raw', { 'Retry-After': '600' }));
    const error = await m.useAccount.getState().deleteAccount('x').catch((e) => e);
    expect(error.message).toMatch(/10 minutes/);
    expect(m.useAccount.getState().status).toBe('in');
  });
});

describe('editing the profile', () => {
  async function signedIn() {
    const net = happyNetwork();
    const m = await load();
    m.useLibrary.getState().hydrate();
    await m.useAccount.getState().login('ada.lovelace@example.com', 'correct horse battery');
    return { net, m };
  }

  it('sends PATCH /api/v1/me, updates state and persists the new profile locally', async () => {
    const { net, m } = await signedIn();
    const seed = 'b'.repeat(64);
    const updatedUser = { ...USER, display_name: 'Ada L.', avatar_url: `/api/v1/avatar/${seed}.svg` };
    net.set('PATCH /api/v1/me', json(updatedUser));

    const result = await m.useAccount.getState().updateProfile({ display_name: 'Ada L.', avatar_seed: seed });
    expect(result).toEqual(updatedUser);
    const patchCalls = net.to('/api/v1/me').filter((r) => r.method === 'PATCH');
    expect(patchCalls[0]!.body).toEqual({ display_name: 'Ada L.', avatar_seed: seed });
    expect(patchCalls[0]!.headers['x-auth-token']).toBe('ACCOUNT-TOKEN');
    expect(m.useAccount.getState().user).toEqual(updatedUser);
    expect(JSON.parse(localStorage.getItem('auralis.account.v1')!).user).toEqual(updatedUser);
  });

  it('maps server validation errors to a friendly display_name field error', async () => {
    const { net, m } = await signedIn();
    net.set('PATCH /api/v1/me', problem(400, 'invalid_request', 'Enter a display name of 1 to 48 characters.'));
    const error = await m.useAccount.getState().updateProfile({ display_name: '' }).catch((e) => e);
    expect(error).toBeInstanceOf(m.AccountFormError);
    expect(error.field).toBe('display_name');
    expect(error.message).toBe('Enter a display name of 1 to 48 characters.');
  });
});
