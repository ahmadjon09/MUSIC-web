/**
 * The listener's own library: likes, playlists, listening history, searches
 * and song requests. A guest keeps it in localStorage; a signed-in listener's
 * copy lives on the server (`/me/state`) and this store keeps the two in step —
 * local first so a tap never waits, the server right after.
 */

import { create } from "zustand";
import type { AccountState, Playlist, RequestItem, Track } from "@/lib/types";
import { api } from "@/lib/api";
import { useAuth } from "./auth";

const LOCAL_KEY = "kyum.library.v1";

interface LocalLibrary {
  likes: Record<string, number>;
  playlists: Playlist[];
  history: Array<{ id: string; at: number }>;
  searches: string[];
  requests: RequestItem[];
}

interface LibraryState extends LocalLibrary {
  hydrated: boolean;
  /** Server version number once signed in (0 = none). */
  serverVersion: number;

  hydrate: () => Promise<void>;
  toggleLike: (track: Track) => Promise<void>;
  isLiked: (id: string) => boolean;
  recordPlay: (track?: Track) => void;
  recordSearch: (query: string) => void;
  createPlaylist: (name: string, description?: string) => Promise<Playlist | null>;
  addToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  removeFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  addRequest: (query: string) => Promise<void>;
  /** Push the guest library into the account, then adopt the server's copy. */
  adoptAccount: () => Promise<void>;
  /** Leave the account: keep listening, drop the server-backed data. */
  resetForGuest: () => void;
}

const EMPTY: LocalLibrary = { likes: {}, playlists: [], history: [], searches: [], requests: [] };

function readLocal(): LocalLibrary {
  if (typeof window === "undefined") return { ...EMPTY };
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<LocalLibrary>;
    return {
      likes: parsed.likes ?? {},
      playlists: parsed.playlists ?? [],
      history: parsed.history ?? [],
      searches: parsed.searches ?? [],
      requests: parsed.requests ?? [],
    };
  } catch {
    return { ...EMPTY };
  }
}

function writeLocal(data: LocalLibrary): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
  } catch {
    /* quota */
  }
}

/** Debounced server write: bursts of taps become one PATCH. */
let serverTimer: ReturnType<typeof setTimeout> | null = null;
let serverDirty = false;

function scheduleServerPush(): void {
  if (!useAuth.getState().user) return;
  serverDirty = true;
  if (serverTimer) return;
  serverTimer = setTimeout(() => {
    serverTimer = null;
    if (!serverDirty) return;
    serverDirty = false;
    const lib = useLibrary.getState();
    void api
      .patchState({
        likes: Object.entries(lib.likes).map(([id, at]) => ({ id, at })),
        playlists: lib.playlists,
        history: lib.history.slice(0, 500),
        searches: lib.searches.slice(0, 100),
        requests: lib.requests,
      })
      .catch(() => undefined);
  }, 800);
}

function serverToLibrary(state: AccountState): LocalLibrary {
  const likes: Record<string, number> = {};
  for (const like of state.likes ?? []) likes[like.id] = like.at;
  return {
    likes,
    playlists: state.playlists ?? [],
    history: state.history ?? [],
    searches: state.searches ?? [],
    requests: state.requests ?? [],
  };
}

const local = readLocal();

export const useLibrary = create<LibraryState>((set, get) => ({
  ...local,
  hydrated: false,
  serverVersion: 0,

  async hydrate() {
    if (get().hydrated) return;
    if (useAuth.getState().user) {
      try {
        const state = await api.accountState();
        const fromServer = serverToLibrary(state);
        // Union: a guest's likes are never lost by signing in.
        const merged: LocalLibrary = {
          likes: { ...fromServer.likes, ...get().likes },
          playlists: mergePlaylists(fromServer.playlists, get().playlists),
          history: mergeHistory(fromServer.history, get().history),
          searches: [...new Set([...fromServer.searches, ...get().searches])].slice(0, 100),
          requests: mergeRequests(fromServer.requests, get().requests),
        };
        set({ ...fromServer, ...merged, hydrated: true, serverVersion: state.version ?? 0 });
        writeLocal(merged);
        scheduleServerPush();
        return;
      } catch {
        /* offline or refused — the local copy still works */
      }
    }
    set({ ...readLocal(), hydrated: true });
  },

  isLiked(id) {
    return Boolean(get().likes[id]);
  },

  async toggleLike(track) {
    const likes = { ...get().likes };
    if (likes[track.id]) delete likes[track.id];
    else likes[track.id] = Math.floor(Date.now() / 1000);
    set({ likes });
    writeLocal({ ...pick(get()), likes });
    scheduleServerPush();
    if (useAuth.getState().user) {
      void api
        .sendEvents([{ kind: likes[track.id] ? "like" : "unlike", track_id: track.id, at: Math.floor(Date.now() / 1000) }])
        .catch(() => undefined);
    }
  },

  recordPlay(track) {
    if (!track) return;
    const history = [{ id: track.id, at: Math.floor(Date.now() / 1000) }, ...get().history.filter((h) => h.id !== track.id)].slice(0, 500);
    set({ history });
    writeLocal({ ...pick(get()), history });
    if (useAuth.getState().user) {
      void api.sendEvents([{ kind: "play", track_id: track.id, at: Math.floor(Date.now() / 1000) }], { keepalive: true }).catch(() => undefined);
    }
    scheduleServerPush();
  },

  recordSearch(query) {
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    const searches = [trimmed, ...get().searches.filter((s) => s.toLowerCase() !== trimmed.toLowerCase())].slice(0, 100);
    set({ searches });
    writeLocal({ ...pick(get()), searches });
    if (useAuth.getState().user) {
      void api.sendEvents([{ kind: "search", query: trimmed, at: Math.floor(Date.now() / 1000) }]).catch(() => undefined);
    }
    scheduleServerPush();
  },

  async createPlaylist(name, description) {
    const playlist: Playlist = {
      id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim() || "Yangi pleylist",
      description: description?.trim() || null,
      track_ids: [],
      created_at: Math.floor(Date.now() / 1000),
      updated_at: Math.floor(Date.now() / 1000),
      visibility: "private",
    };
    const playlists = [playlist, ...get().playlists];
    set({ playlists });
    writeLocal({ ...pick(get()), playlists });
    scheduleServerPush();
    return playlist;
  },

  async addToPlaylist(playlistId, trackId) {
    const playlists = get().playlists.map((playlist) =>
      playlist.id === playlistId && !playlist.track_ids.includes(trackId)
        ? { ...playlist, track_ids: [...playlist.track_ids, trackId], updated_at: Math.floor(Date.now() / 1000) }
        : playlist,
    );
    set({ playlists });
    writeLocal({ ...pick(get()), playlists });
    scheduleServerPush();
  },

  async removeFromPlaylist(playlistId, trackId) {
    const playlists = get().playlists.map((playlist) =>
      playlist.id === playlistId
        ? { ...playlist, track_ids: playlist.track_ids.filter((id) => id !== trackId), updated_at: Math.floor(Date.now() / 1000) }
        : playlist,
    );
    set({ playlists });
    writeLocal({ ...pick(get()), playlists });
    scheduleServerPush();
  },

  async deletePlaylist(playlistId) {
    const playlists = get().playlists.filter((playlist) => playlist.id !== playlistId);
    set({ playlists });
    writeLocal({ ...pick(get()), playlists });
    scheduleServerPush();
  },

  async addRequest(query) {
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    const item: RequestItem = { query: trimmed, status: "queued", created_at: Math.floor(Date.now() / 1000) };
    const requests = [item, ...get().requests].slice(0, 100);
    set({ requests });
    writeLocal({ ...pick(get()), requests });
    scheduleServerPush();
  },

  async adoptAccount() {
    set({ hydrated: false });
    await get().hydrate();
  },

  resetForGuest() {
    const fresh = readLocal();
    set({ ...fresh, serverVersion: 0 });
  },
}));

function pick(state: LibraryState): LocalLibrary {
  return { likes: state.likes, playlists: state.playlists, history: state.history, searches: state.searches, requests: state.requests };
}

function mergePlaylists(server: Playlist[], local: Playlist[]): Playlist[] {
  const byId = new Map(server.map((p) => [p.id, p]));
  for (const playlist of local) if (!byId.has(playlist.id)) byId.set(playlist.id, playlist);
  return [...byId.values()].sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
}

function mergeHistory(server: Array<{ id: string; at: number }>, local: Array<{ id: string; at: number }>) {
  const byId = new Map(server.map((h) => [h.id, h]));
  for (const item of local) {
    const existing = byId.get(item.id);
    if (!existing || existing.at < item.at) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, 500);
}

function mergeRequests(server: RequestItem[], local: RequestItem[]): RequestItem[] {
  const seen = new Set(server.map((r) => `${r.query}|${r.created_at}`));
  return [...server, ...local.filter((r) => !seen.has(`${r.query}|${r.created_at}`))].slice(0, 100);
}
