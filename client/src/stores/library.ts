import { t, useLocale } from '../lib/i18n';
/**
 * The listener's library: likes, playlists, history, recent searches.
 *
 * It lives in this browser (localStorage), so it works offline, instantly and for
 * someone who never signs in. For a signed-in listener it is also mirrored to the
 * account: likes and searches are queued to the outbox as they happen, and
 * `adopt` merges what the account holds back in. The browser copy stays the source
 * of truth for what is on screen; the account is what follows the listener to another
 * device.
 */

import { syncGuard } from '../lib/syncGuard';
import { create } from 'zustand';
import { outbox } from '../lib/outbox';
import { sanitizeTrack } from '../lib/sanitize';
import type { PlaylistLocal, Track } from '../lib/types';

const STORAGE_KEY = 'auralis.library.v1';
const HISTORY_LIMIT = 200;
const TRACK_CACHE_LIMIT = 400;
const SEARCH_LIMIT = 20;

export interface HistoryEntry {
  id: string;
  at: number;
}

export interface LibraryState {
  liked: Record<string, Track>;
  /** When each like happened (ms). Older saves have none: those sort last. */
  likedAt: Record<string, number>;
  playlists: PlaylistLocal[];
  history: HistoryEntry[];
  /** Small cache of track objects so the library renders without the network. */
  tracks: Record<string, Track>;
  /** Recent searches, newest first. */
  searches: string[];
  hydrated: boolean;
}

export interface LibraryActions {
  persist: () => void;
  hydrate: () => void;
  toggleLike: (track: Track) => boolean;
  isLiked: (id: string) => boolean;
  likesList: () => Track[];
  createPlaylist: (name: string, firstTrack?: Track) => PlaylistLocal;
  renamePlaylist: (id: string, name: string) => void;
  /** Set (or clear, with `null`) a playlist's cover photo: an on-device data URL or a hosted https URL. */
  setPlaylistCover: (id: string, cover: string | null) => void;
  deletePlaylist: (id: string) => void;
  addToPlaylist: (playlistId: string, track: Track) => void;
  removeFromPlaylist: (playlistId: string, trackId: string) => void;
  reorderPlaylist: (playlistId: string, from: number, to: number) => void;
  recordPlay: (track: Track) => void;
  historyList: () => Track[];
  clearHistory: () => void;
  recordSearch: (query: string) => void;
  clearSearches: () => void;
  exportJson: () => string;
  importJson: (json: string) => { likes: number; playlists: number; history: number };
  remember: (tracks: Track[]) => void;
  /** Merge what the account holds (already resolved to tracks) into this browser. */
  adopt: (input: { likes: { track: Track; at: number }[]; history: { track: Track; at: number }[]; searches: string[] }) => void;
  /** What a first sync sends: ids and times only. */
  snapshot: () => { likes: { id: string; at: number }[]; history: { id: string; at: number }[]; searches: string[] };
  /** Forget everything on this device. */
  wipe: () => void;
}

export type LibraryStore = LibraryState & LibraryActions;

const empty: LibraryState = { liked: {}, likedAt: {}, playlists: [], history: [], tracks: {}, searches: [], hydrated: false };

function persist(state: LibraryState): void {
  if (typeof window === 'undefined') return;
  const body = (full: boolean) =>
    JSON.stringify({
      liked: Object.values(state.liked),
      likedAt: state.likedAt,
      playlists: state.playlists,
      history: full ? state.history : state.history.slice(0, 50),
      tracks: full ? state.tracks : {},
      searches: state.searches,
    });
  try {
    window.localStorage.setItem(STORAGE_KEY, body(true));
  } catch {
    // Quota exceeded: drop the track cache (it can be refetched) and retry once.
    try {
      window.localStorage.setItem(STORAGE_KEY, body(false));
    } catch {
      /* give up quietly; the in-memory library still works for this session */
    }
  }
}

function newId(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const cleanTracks = (list: unknown): Track[] =>
  Array.isArray(list) ? list.map(sanitizeTrack).filter((track): track is Track => track !== null) : [];

const cleanHistory = (list: unknown): HistoryEntry[] =>
  Array.isArray(list)
    ? list.filter((e): e is HistoryEntry => !!e && typeof (e as HistoryEntry).id === 'string' && Number.isFinite((e as HistoryEntry).at))
    : [];

function trimTracks(tracks: Record<string, Track>, keep: Set<string>): Record<string, Track> {
  const ids = Object.keys(tracks);
  if (ids.length <= TRACK_CACHE_LIMIT) return tracks;
  const out = { ...tracks };
  for (const id of ids) {
    if (Object.keys(out).length <= TRACK_CACHE_LIMIT) break;
    if (!keep.has(id)) delete out[id];
  }
  return out;
}

export const useLibrary = create<LibraryStore>()((set, get) => ({
  ...empty,
  persist: () => persist(get()),

  hydrate: () => {
    if (typeof window === 'undefined' || get().hydrated) return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Record<string, unknown>;
        const liked: Record<string, Track> = {};
        for (const track of cleanTracks(saved.liked)) liked[track.id] = track;
        const tracks: Record<string, Track> = {};
        for (const track of cleanTracks(Object.values((saved.tracks as object) ?? {}))) tracks[track.id] = track;
        const likedAt: Record<string, number> = {};
        for (const [id, at] of Object.entries((saved.likedAt as Record<string, unknown>) ?? {})) {
          if (liked[id] && typeof at === 'number' && Number.isFinite(at)) likedAt[id] = at;
        }
        set({
          liked,
          likedAt,
          playlists: Array.isArray(saved.playlists)
            ? (saved.playlists as PlaylistLocal[])
                .filter((p) => p && typeof p.id === 'string' && Array.isArray(p.trackIds))
                // A cover is either a data URL this app wrote or the https URL the image
                // uploader returned; anything else is dropped rather than handed to an
                // <img> (a saved file could have been edited by hand).
                .map((p) => (typeof p.cover === 'string' && (p.cover.startsWith('data:image/') || p.cover.startsWith('https://')) ? p : { ...p, cover: undefined }))
            : [],
          history: cleanHistory(saved.history),
          tracks,
          searches: Array.isArray(saved.searches) ? (saved.searches as unknown[]).filter((q): q is string => typeof q === 'string').slice(0, SEARCH_LIMIT) : [],
          hydrated: true,
        });
        return;
      }
    } catch {
      /* corrupt storage: start clean rather than crash */
    }
    set({ hydrated: true });
  },

  toggleLike: (track) => {
    const state = get();
    const liked = { ...state.liked };
    const likedAt = { ...state.likedAt };
    const tracks = { ...state.tracks, [track.id]: track };
    const nowLiked = !liked[track.id];
    const at = Date.now();
    if (nowLiked) {
      liked[track.id] = track;
      likedAt[track.id] = at;
    } else {
      delete liked[track.id];
      delete likedAt[track.id];
    }
    set({ liked, likedAt, tracks });
    persist({ ...state, liked, likedAt, tracks });
    outbox.push({ type: nowLiked ? 'like' : 'unlike', track_id: track.id, at });
    return nowLiked;
  },

  isLiked: (id) => Boolean(get().liked[id]),

  likesList: () => {
    const { liked, likedAt } = get();
    // Newest like first. Likes saved before times were recorded keep their saved order, after the dated ones.
    return Object.values(liked)
      .map((track, order) => ({ track, order, at: likedAt[track.id] ?? 0 }))
      .sort((a, b) => b.at - a.at || b.order - a.order)
      .map((entry) => entry.track);
  },

  createPlaylist: (name, firstTrack) => {
    const now = Date.now();
    const playlist: PlaylistLocal = {
      id: newId(),
      name: name.trim().slice(0, 60) || t("New playlist"),
      trackIds: firstTrack ? [firstTrack.id] : [],
      createdAt: now,
      updatedAt: now,
    };
    const state = get();
    const playlists = [...state.playlists, playlist];
    const tracks = firstTrack ? { ...state.tracks, [firstTrack.id]: firstTrack } : state.tracks;
    set({ playlists, tracks });
    persist({ ...state, playlists, tracks });
    return playlist;
  },

  renamePlaylist: (id, name) => {
    const state = get();
    const playlists = state.playlists.map((p) => (p.id === id ? { ...p, name: name.trim().slice(0, 60) || p.name, updatedAt: Date.now() } : p));
    set({ playlists });
    persist({ ...state, playlists });
  },

  setPlaylistCover: (id, cover) => {
    const state = get();
    const playlists = state.playlists.map((p) =>
      p.id === id ? { ...p, cover: cover ?? undefined, updatedAt: Date.now() } : p,
    );
    set({ playlists });
    persist({ ...state, playlists });
  },

  deletePlaylist: (id) => {
    const state = get();
    const playlists = state.playlists.filter((p) => p.id !== id);
    set({ playlists });
    persist({ ...state, playlists });
  },

  addToPlaylist: (playlistId, track) => {
    const state = get();
    const playlists = state.playlists.map((p) =>
      p.id !== playlistId || p.trackIds.includes(track.id) ? p : { ...p, trackIds: [...p.trackIds, track.id], updatedAt: Date.now() },
    );
    const tracks = { ...state.tracks, [track.id]: track };
    set({ playlists, tracks });
    persist({ ...state, playlists, tracks });
  },

  removeFromPlaylist: (playlistId, trackId) => {
    const state = get();
    const playlists = state.playlists.map((p) =>
      p.id === playlistId ? { ...p, trackIds: p.trackIds.filter((id) => id !== trackId), updatedAt: Date.now() } : p,
    );
    set({ playlists });
    persist({ ...state, playlists });
  },

  reorderPlaylist: (playlistId, from, to) => {
    const state = get();
    const playlists = state.playlists.map((p) => {
      if (p.id !== playlistId) return p;
      const trackIds = [...p.trackIds];
      if (from < 0 || to < 0 || from >= trackIds.length || to >= trackIds.length) return p;
      const [moved] = trackIds.splice(from, 1);
      if (moved === undefined) return p;
      trackIds.splice(to, 0, moved);
      return { ...p, trackIds, updatedAt: Date.now() };
    });
    set({ playlists });
    persist({ ...state, playlists });
  },

  recordPlay: (track) => {
    const state = get();
    const history = [{ id: track.id, at: Date.now() }, ...state.history.filter((entry) => entry.id !== track.id)].slice(0, HISTORY_LIMIT);
    const tracks = trimTracks({ ...state.tracks, [track.id]: track }, new Set([...history.map((e) => e.id), ...Object.keys(state.liked)]));
    set({ history, tracks });
    persist({ ...state, history, tracks });
  },

  remember: (incoming) => {
    const state = get();
    const tracks = { ...state.tracks };
    let changed = false;
    for (const track of incoming) {
      if (!tracks[track.id]) {
        tracks[track.id] = track;
        changed = true;
      }
    }
    if (!changed) return;
    set({ tracks });
    persist({ ...state, tracks });
  },

  historyList: () => {
    const { history, tracks, liked } = get();
    return history.map((entry) => tracks[entry.id] ?? liked[entry.id]).filter((track): track is Track => Boolean(track));
  },

  clearHistory: () => {
    const state = get();
    set({ history: [] });
    persist({ ...state, history: [] });
  },

  recordSearch: (query) => {
    const q = query.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (q.length < 2) return;
    const state = get();
    const searches = [q, ...state.searches.filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(0, SEARCH_LIMIT);
    set({ searches });
    persist({ ...state, searches });
    outbox.push({ type: 'search', q, at: Date.now() });
  },

  clearSearches: () => {
    const state = get();
    set({ searches: [] });
    persist({ ...state, searches: [] });
  },

  exportJson: () => {
    const state = get();
    return JSON.stringify(
      {
        format: 'auralis-library',
        version: 2,
        exportedAt: new Date().toISOString(),
        liked: Object.values(state.liked),
        likedAt: state.likedAt,
        playlists: state.playlists,
        history: state.history,
        searches: state.searches,
        tracks: state.tracks,
      },
      null,
      2,
    );
  },

  importJson: (json) => {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (parsed.format && parsed.format !== 'auralis-library') throw new Error(t("That file is not an Auralis library export."));
    const state = get();
    const incomingLiked = cleanTracks(parsed.liked);
    const liked = { ...state.liked };
    const likedAt = { ...state.likedAt };
    const importedAt = (parsed.likedAt as Record<string, unknown>) ?? {};
    for (const track of incomingLiked) {
      liked[track.id] = track;
      const at = importedAt[track.id];
      if (likedAt[track.id] === undefined && typeof at === 'number') likedAt[track.id] = at;
    }
    const playlists = [...state.playlists];
    const incomingPlaylists = Array.isArray(parsed.playlists) ? (parsed.playlists as PlaylistLocal[]).filter((p) => p && typeof p.id === 'string' && Array.isArray(p.trackIds)) : [];
    for (const playlist of incomingPlaylists) if (!playlists.some((existing) => existing.id === playlist.id)) playlists.push(playlist);
    const seen = new Set(state.history.map((entry) => entry.id));
    const incomingHistory = cleanHistory(parsed.history);
    const history = [...state.history, ...incomingHistory.filter((entry) => !seen.has(entry.id))].sort((a, b) => b.at - a.at).slice(0, HISTORY_LIMIT);
    const incomingTracks: Record<string, Track> = {};
    for (const track of cleanTracks(Object.values((parsed.tracks as object) ?? {}))) incomingTracks[track.id] = track;
    const tracks = { ...state.tracks, ...incomingTracks };
    const searches = [...new Set([...state.searches, ...(Array.isArray(parsed.searches) ? (parsed.searches as unknown[]).filter((q): q is string => typeof q === 'string') : [])])].slice(0, SEARCH_LIMIT);
    set({ liked, likedAt, playlists, history, tracks, searches });
    persist({ ...state, liked, likedAt, playlists, history, tracks, searches });
    return { likes: incomingLiked.length, playlists: incomingPlaylists.length, history: incomingHistory.length };
  },

  adopt: ({ likes, history, searches }) => {
    const state = get();
    const liked = { ...state.liked };
    const likedAt = { ...state.likedAt };
    const tracks = { ...state.tracks };
    for (const { track, at } of likes) {
      const clean = sanitizeTrack(track);
      if (!clean) continue;
      tracks[clean.id] = clean;
      if (!liked[clean.id]) {
        liked[clean.id] = clean;
        likedAt[clean.id] = at;
      } else if (likedAt[clean.id] === undefined) {
        likedAt[clean.id] = at;
      }
    }
    const latest = new Map(state.history.map((entry) => [entry.id, entry.at]));
    for (const { track, at } of history) {
      const clean = sanitizeTrack(track);
      if (!clean) continue;
      tracks[clean.id] = clean;
      if ((latest.get(clean.id) ?? 0) < at) latest.set(clean.id, at);
    }
    const merged = [...latest.entries()].map(([id, at]) => ({ id, at })).sort((a, b) => b.at - a.at).slice(0, HISTORY_LIMIT);
    const nextSearches = [...new Set([...state.searches, ...searches])].slice(0, SEARCH_LIMIT);
    const kept = trimTracks(tracks, new Set([...merged.map((e) => e.id), ...Object.keys(liked)]));
    set({ liked, likedAt, history: merged, tracks: kept, searches: nextSearches });
    persist({ ...state, liked, likedAt, history: merged, tracks: kept, searches: nextSearches });
  },

  snapshot: () => {
    const { liked, likedAt, history, searches } = get();
    return {
      likes: Object.keys(liked).slice(0, 2000).map((id) => ({ id, at: likedAt[id] ?? Date.now() })),
      history: history.slice(0, 500).map((entry) => ({ id: entry.id, at: entry.at })),
      searches: searches.slice(0, 100),
    };
  },

  wipe: () => {
    syncGuard.localOnly = true;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* nothing to remove */
    }
    set({ ...empty, hydrated: true });
    syncGuard.localOnly = false;
  },
}));

export function playlistTracks(playlist: PlaylistLocal | undefined, tracks: Record<string, Track>): Track[] {
  if (!playlist) return [];
  return playlist.trackIds.map((id) => tracks[id]).filter((track): track is Track => Boolean(track));
}

/** Keep a previous account's device copy out of a different account's first sync. */
export function claimLibrary(owner: string): void {
  useLibrary.getState().hydrate();
  try {
    const prior = localStorage.getItem('auralis.library.owner');
    if (prior && prior !== owner) {
      localStorage.setItem(`auralis.library.saved.${prior}`, localStorage.getItem(STORAGE_KEY) ?? '{}');
      const saved = localStorage.getItem(`auralis.library.saved.${owner}`);
      localStorage.setItem(`auralis.interests.${prior}`, JSON.stringify(useLocale.getState().interests));
      const interests: unknown = JSON.parse(localStorage.getItem(`auralis.interests.${owner}`) ?? '[]');
      syncGuard.localOnly = true;
      try {
        useLocale.getState().setInterests(Array.isArray(interests) ? interests.filter((v): v is string => typeof v === 'string') : []);
        useLibrary.setState({ ...empty });
        if (saved) localStorage.setItem(STORAGE_KEY, saved);
        else localStorage.removeItem(STORAGE_KEY);
        useLibrary.getState().hydrate();
      } finally { syncGuard.localOnly = false; }
    }
    localStorage.setItem('auralis.library.owner', owner);
  } catch { /* Storage may be unavailable; the current device copy still works. */ }
}
