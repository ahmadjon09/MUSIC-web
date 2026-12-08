/**
 * Who is signed in. The account token lives in localStorage (it must survive
 * a reload — this is a client-rendered app), the profile is refetched from
 * `/me` on boot so a revoked token shows as signed out, not as stale data.
 */

import { create } from "zustand";
import { api, getAuthToken, onAuthInvalid, setAuthToken } from "@/lib/api";
import type { AccountUser } from "@/lib/types";

const TOKEN_KEY = "kyum.auth.v1";

interface AuthState {
  user: AccountUser | null;
  ready: boolean;
  error: string | null;

  boot: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName: string | undefined, acceptedTerms: boolean) => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (patch: { display_name?: string }) => Promise<void>;
  clearError: () => void;
}

function readToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
}

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  ready: false,
  error: null,

  async boot() {
    const token = readToken();
    if (!token) {
      set({ ready: true });
      return;
    }
    setAuthToken(token);
    try {
      const { user } = await api.me();
      set({ user, ready: true });
    } catch {
      // A stored token the server refuses must not keep the UI signed in.
      setAuthToken(null);
      writeToken(null);
      set({ user: null, ready: true });
    }
  },

  async login(email, password) {
    set({ error: null });
    try {
      const response = await api.login(email.trim().toLowerCase(), password);
      setAuthToken(response.token);
      writeToken(response.token);
      set({ user: response.user });
      await adoptLibraryForAccount();
    } catch (error) {
      set({ error: (error as Error).message });
      throw error;
    }
  },

  async register(email, password, displayName, acceptedTerms) {
    set({ error: null });
    try {
      const response = await api.register(email.trim().toLowerCase(), password, displayName, acceptedTerms);
      setAuthToken(response.token);
      writeToken(response.token);
      set({ user: response.user });
      await adoptLibraryForAccount();
    } catch (error) {
      set({ error: (error as Error).message });
      throw error;
    }
  },

  async logout() {
    await api.logout().catch(() => undefined);
    setAuthToken(null);
    writeToken(null);
    set({ user: null });
    resetLibraryForGuest();
  },

  async updateProfile(patch) {
    await api.updateProfile(patch);
    const { user } = get();
    if (user) set({ user: { ...user, ...patch } });
  },

  clearError() {
    set({ error: null });
  },
}));

/* Imported lazily to keep the module graph acyclic (library imports auth). */
async function adoptLibraryForAccount(): Promise<void> {
  const { useLibrary } = await import("./library");
  await useLibrary.getState().adoptAccount();
}
function resetLibraryForGuest(): void {
  void import("./library").then(({ useLibrary }) => useLibrary.getState().resetForGuest());
}

onAuthInvalid(() => {
  writeToken(null);
  setAuthToken(null);
  useAuth.setState({ user: null });
});

/** Exposed for the API layer's boot path. */
export function currentToken(): string | null {
  return getAuthToken() ?? readToken();
}
