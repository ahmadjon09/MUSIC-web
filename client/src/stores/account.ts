import { syncGuard } from '../lib/syncGuard';
import { t } from '../lib/i18n';
/** Account sessions and the legacy event-library bridge. */

import { create } from 'zustand';
import { api, ApiError, onAuthInvalid, setAccountId, setAuthToken } from '../lib/api';
import { clearSnapshots } from '../lib/listening-cache';
import { outbox } from '../lib/outbox';
import type { AccountLibrary, AccountUser, AuthResponse, Track } from '../lib/types';
import { claimLibrary, useLibrary } from './library';

const STORAGE_KEY = 'auralis.account.v1';
/** Most tracks resolved from ids in one reconciliation (two lookups of 60). */
const RESOLVE_LIMIT = 120;
const LOOKUP_CHUNK = 60;

interface Stored {
  token: string;
  expires_at: number;
  user: AccountUser;
}

export interface AccountState {
  user: AccountUser | null;
  stats: AccountLibrary['stats'] | null;
  status: 'out' | 'busy' | 'in';
  hydrated: boolean;
  hydrate: () => void;
  register: (email: string, password: string, displayName?: string, termsAccepted?: boolean) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  /** Sign out. With `wipeDevice` the library on this device goes too. */
  logout: (options?: { wipeDevice?: boolean }) => Promise<void>;
  refresh: () => Promise<void>;
  /** Update the listener's display name and/or avatar look. */
  updateProfile: (patch: { display_name?: string; avatar_seed?: string }) => Promise<AccountUser>;
  /** Upload a photo of their own, cropped to the square they framed. */
  uploadPhoto: (file: Blob, crop: { x: number; y: number; side: number }) => Promise<AccountUser>;
  /** Remove the photo and go back to the generated avatar. */
  deletePhoto: () => Promise<AccountUser>;
  /** Erase the account on the server, then sign out here. Needs the password. */
  deleteAccount: (password: string) => Promise<void>;
}

/** An error that is safe to show a listener as is. */
export class AccountFormError extends Error {
  constructor(
    message: string,
    readonly field?: 'email' | 'password' | 'display_name' | 'avatar_seed' | 'photo',
  ) {
    super(message);
    this.name = 'AccountFormError';
  }
}

/** Plain-language copy for every way sign-in can fail. Never the raw error. */
export function friendlyAuthError(error: unknown): AccountFormError {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'account_banned':
        return new AccountFormError(t('This account has been suspended.'));
      case 'invalid_credentials':
        return new AccountFormError(t("That email and password don't match. Check them and try again."), 'password');
      case 'email_taken':
        return new AccountFormError(t("That email already has an account. Try signing in instead."), 'email');
      case 'account_locked': {
        const minutes = Math.max(1, Math.ceil((error.retryAfter ?? 60) / 60));
        return new AccountFormError(t("Too many attempts. Try again in {v0} {v1}.", { v0: minutes, v1: t(minutes === 1 ? 'minute' : 'minutes') }));
      }
      case 'rate_limited':
        return new AccountFormError(t("Too many requests. Wait a moment and try again."));
      case 'network_error':
        return new AccountFormError(t("You're offline. Connect and try again."));
    }
    // The API's own validation sentences ("Enter a valid email address.") are written for people.
    if (error.status === 400 && /^[A-Z][^{}[\]]{3,110}[.!]$/.test(error.message)) {
      const field = /email/i.test(error.message)
        ? 'email'
        : /password/i.test(error.message)
          ? 'password'
          : /display name/i.test(error.message)
            ? 'display_name'
            : /avatar/i.test(error.message)
              ? 'avatar_seed'
              : /photo/i.test(error.message)
                ? 'photo'
                : undefined;
      return new AccountFormError(t(error.message), field);
    }
  }
  return new AccountFormError(t("We couldn't do that right now. Try again in a moment."));
}

function readStored(): Stored | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Partial<Stored>;
    if (typeof saved.token !== 'string' || !saved.user || typeof saved.user.id !== 'string') return null;
    if (typeof saved.expires_at === 'number' && saved.expires_at * 1000 < Date.now()) return null;
    return saved as Stored;
  } catch {
    return null;
  }
}

function writeStored(value: Stored | null): void {
  try {
    if (value) localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the session still works until the tab closes */
  }
}

/** Bring what the account holds into this browser: ids become tracks, then merge. */
export async function adoptAccountLibrary(library: AccountLibrary): Promise<void> {
  const owner = useAccount.getState().user?.id;
  const have = useLibrary.getState();
  const known = (id: string): Track | undefined => have.liked[id] ?? have.tracks[id];
  const missing = [...new Set([...library.likes.map((e) => e.id), ...library.history.map((e) => e.id)])]
    .filter((id) => !known(id))
    .slice(0, RESOLVE_LIMIT);
  const found = new Map<string, Track>();
  try {
    for (let i = 0; i < missing.length; i += LOOKUP_CHUNK) {
      const page = await api.lookup(missing.slice(i, i + LOOKUP_CHUNK));
      for (const track of page.items) found.set(track.id, track);
    }
  } catch {
    /* partial is fine: what could not be resolved arrives next time */
  }
  if (useAccount.getState().user?.id !== owner) return;
  const pair = (entry: { id: string; at: number }) => {
    const track = known(entry.id) ?? found.get(entry.id);
    return track ? { track, at: entry.at * 1000 } : null; // the account stores seconds
  };
  useLibrary.getState().adopt({
    likes: library.likes.filter((e) => !syncGuard.tombstones.has(`like:${e.id}`)).map(pair).filter((x): x is { track: Track; at: number } => x !== null),
    history: library.history.filter((e) => !syncGuard.tombstones.has(`history:${e.id}`)).map(pair).filter((x): x is { track: Track; at: number } => x !== null),
    searches: library.searches.map((s) => s.q),
  });
}

export const useAccount = create<AccountState>()((set, get) => {
  /** Run an account write, turning whatever comes back into something worth showing. */
  async function attempt<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw friendlyAuthError(error);
    }
  }

  /** Keep the store and the stored token in step with the account the server returned. */
  function save(updated: AccountUser): AccountUser {
    set({ user: updated });
    const stored = readStored();
    if (stored) writeStored({ ...stored, user: updated });
    return updated;
  }

  /** Merge both ways, once. Never throws: the listener is signed in either way. */
  async function reconcile(): Promise<void> {
    const owner = get().user?.id;
    try {
      await syncGuard.ready;
      if (get().user?.id !== owner) return;
      const merged = await api.sync(useLibrary.getState().snapshot());
      if (get().user?.id !== owner) return;
      set({ stats: merged.stats });
      await adoptAccountLibrary(merged);
    } catch {
      /* offline or the API is waking up: the next launch retries */
    }
  }

  async function begin(auth: AuthResponse): Promise<void> {
    claimLibrary(auth.user.id);
    setAuthToken(auth.token);
    setAccountId(auth.user.id);
    writeStored({ token: auth.token, expires_at: auth.expires_at, user: auth.user });
    outbox.restore();
    clearSnapshots('auralis.picks'); // picks are personal: recompute them for this account
    set({ user: auth.user, status: 'in' });
    useLibrary.getState().hydrate();
    await reconcile();
  }

  function leave(): void {
    setAuthToken(null);
    setAccountId(null);
    writeStored(null);
    outbox.clear();
    clearSnapshots('auralis.picks');
    set({ user: null, stats: null, status: 'out' });
  }

  return {
    user: null,
    stats: null,
    status: 'out',
    hydrated: false,

    hydrate: () => {
      if (get().hydrated) return;
      set({ hydrated: true });
      // The server says a stored token no longer works: drop it quietly.
      onAuthInvalid(() => leave());
      const stored = readStored();
      if (!stored) {
        writeStored(null);
        return;
      }
      claimLibrary(stored.user.id);
      setAuthToken(stored.token);
      setAccountId(stored.user.id);
      set({ user: stored.user, status: 'in' });
      outbox.restore();
      // Refresh in the background: stats, and anything done on another device.
      setTimeout(() => void get().refresh(), 1200);
    },

    register: async (email, password, displayName, termsAccepted) => {
      set({ status: 'busy' });
      try {
        await begin(await api.register(email.trim(), password, displayName, termsAccepted));
      } catch (error) {
        set({ status: get().user ? 'in' : 'out' });
        throw friendlyAuthError(error);
      }
    },

    login: async (email, password) => {
      set({ status: 'busy' });
      try {
        await begin(await api.login(email.trim(), password));
      } catch (error) {
        set({ status: get().user ? 'in' : 'out' });
        throw friendlyAuthError(error);
      }
    },

    logout: async (options = {}) => {
      // Give the last few plays a chance to arrive while the token still works.
      await Promise.race([outbox.flush({ force: true }), new Promise((resolve) => setTimeout(resolve, 2000))]).catch(() => undefined);
      await api.logout().catch(() => undefined);
      leave();
      if (options.wipeDevice) useLibrary.getState().wipe();
    },

    deleteAccount: async (password) => {
      try {
        await api.deleteAccount(password);
      } catch (error) {
        // A wrong password here is not "email and password don't match": say what it is.
        if (error instanceof ApiError && error.code === 'invalid_credentials') throw new AccountFormError(t("That password isn't right."), 'password');
        throw friendlyAuthError(error);
      }
      leave(); // the account no longer exists, so neither does the token; this device's library stays unless removed separately
    },

    refresh: async () => {
      const owner = get().user?.id;
      if (!owner) return;
      try {
        await syncGuard.ready;
        if (get().user?.id !== owner) return;
        const me = await api.me();
        if (get().user?.id !== owner) return;
        set({ user: me.user, stats: me.library.stats });
        const stored = readStored();
        if (stored) writeStored({ ...stored, user: me.user });
        await adoptAccountLibrary(me.library);
      } catch {
        /* offline: keep what we have */
      }
    },

    updateProfile: async (patch) => save(await attempt(() => api.updateProfile(patch))),

    uploadPhoto: async (file, crop) => save(await attempt(() => api.uploadPhoto(file, crop))),

    deletePhoto: async () => save(await attempt(() => api.deletePhoto())),
  };
});
