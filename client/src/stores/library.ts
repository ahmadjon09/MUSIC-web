/**
 * Local library: likes, playlists and play history live in localStorage.
 * No accounts, so this file *is* the user's account — hence the export/import.
 */

import { create } from 'zustand';
import { recordEvent } from '../lib/events';
import type { PlaylistLocal, Track } from '../lib/types';

const STORAGE_KEY = 'auralis.library.v1';
const HISTORY_LIMIT = 200;
const TRACK_CACHE_LIMIT = 400;

export interface LibraryState {
  liked: Record<string, Track>;
  playlists: PlaylistLocal[];
  history: { id: string; at: number }[];
  /** Small cache of track objects so the library renders without the network. */
  tracks: Record<string, Track>;
  hydrated: boolean;
}

export interface LibraryActions {
  hydrate: () => void;
  toggleLike: (track: Track) => boolean;
  isLiked: (id: string) => boolean;
  likesList: () => Track[];
  createPlaylist: (name: string) => PlaylistLocal;
  renamePlaylist: (id: string, name: string) => void;
  deletePlaylist: (id: string) => void;
  addToPlaylist: (playlistId: string, track: Track) => void;
  removeFromPlaylist: (playlistId: string, trackId: string) => void;
  reorderPlaylist: (playlistId: string, from: number, to: number) => void;
  recordPlay: (track: Track) => void;
  historyList: () => Track[];
  clearHistory: () => void;
  exportJson: () => string;
  importJson: (json: string) => { likes: number; playlists: number; history: number };
  remember: (tracks: Track[]) => void;
}

export type LibraryStore = LibraryState & LibraryActions;

const empty: LibraryState = { liked: {}, playlists: [], history: [], tracks: {}, hydrated: false };

function persist(state: LibraryState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        liked: Object.values(state.liked),
        playlists: state.playlists,
        history: state.history,
        tracks: state.tracks,
      }),
    );
  } catch {
    /* quota exceeded: drop the track cache and retry once */
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ liked: Object.values(state.liked), playlists: state.playlists, history: state.history.slice(0, 50), tracks: {} }),
      );
    } catch {
      /* give up quietly; the in-memory library still works for this session */
    }
  }
}

function newId(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

declare global {
  interface Window {
    /** One store per tab, shared by every island that mounts. */
    __auralis_library_store__?: typeof rawLibraryStore;
  }
}

const rawLibraryStore = create<LibraryStore>()((set, get) => ({
  ...empty,

  hydrate: () => {
    if (typeof window === 'undefined' || get().hydrated) return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          liked?: Track[];
          playlists?: PlaylistLocal[];
          history?: { id: string; at: number }[];
          tracks?: Record<string, Track>;
        };
        const liked: Record<string, Track> = {};
        for (const track of parsed.liked ?? []) liked[track.id] = track;
        set({
          liked,
          playlists: parsed.playlists ?? [],
          history: parsed.history ?? [],
          tracks: parsed.tracks ?? {},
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
    const tracks = { ...state.tracks, [track.id]: track };
    const nowLiked = !liked[track.id];
    if (nowLiked) { liked[track.id] = track; recordEvent(track.id, 'like'); }
    else delete liked[track.id];
    const next = { ...state, liked, tracks };
    set({ liked, tracks });
    persist(next);
    return nowLiked;
  },

  isLiked: (id) => Boolean(get().liked[id]),

  likesList: () => Object.values(get().liked).sort((a, b) => Number(b.id) - Number(a.id)),

  createPlaylist: (name) => {
    const playlist: PlaylistLocal = {
      id: newId(),
      name: name.trim() || 'New playlist',
      trackIds: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const playlists = [...get().playlists, playlist];
    set({ playlists });
    persist({ ...get(), playlists });
    return playlist;
  },

  renamePlaylist: (id, name) => {
    const playlists = get().playlists.map((playlist) =>
      playlist.id === id ? { ...playlist, name: name.trim() || playlist.name, updatedAt: Date.now() } : playlist,
    );
    set({ playlists });
    persist({ ...get(), playlists });
  },

  deletePlaylist: (id) => {
    const playlists = get().playlists.filter((playlist) => playlist.id !== id);
    set({ playlists });
    persist({ ...get(), playlists });
  },

  addToPlaylist: (playlistId, track) => {
    const state = get();
    const playlists = state.playlists.map((playlist) => {
      if (playlist.id !== playlistId) return playlist;
      if (playlist.trackIds.includes(track.id)) return playlist;
      return { ...playlist, trackIds: [...playlist.trackIds, track.id], updatedAt: Date.now() };
    });
    const tracks = { ...state.tracks, [track.id]: track };
    set({ playlists, tracks });
    persist({ ...state, playlists, tracks });
  },

  removeFromPlaylist: (playlistId, trackId) => {
    const playlists = get().playlists.map((playlist) =>
      playlist.id === playlistId
        ? { ...playlist, trackIds: playlist.trackIds.filter((id) => id !== trackId), updatedAt: Date.now() }
        : playlist,
    );
    set({ playlists });
    persist({ ...get(), playlists });
  },

  reorderPlaylist: (playlistId, from, to) => {
    const playlists = get().playlists.map((playlist) => {
      if (playlist.id !== playlistId) return playlist;
      const trackIds = [...playlist.trackIds];
      if (from < 0 || to < 0 || from >= trackIds.length || to >= trackIds.length) return playlist;
      const [moved] = trackIds.splice(from, 1);
      if (moved === undefined) return playlist;
      trackIds.splice(to, 0, moved);
      return { ...playlist, trackIds, updatedAt: Date.now() };
    });
    set({ playlists });
    persist({ ...get(), playlists });
  },

  recordPlay: (track) => {
    recordEvent(track.id, 'play');
    const state = get();
    const history = [{ id: track.id, at: Date.now() }, ...state.history.filter((entry) => entry.id !== track.id)].slice(
      0,
      HISTORY_LIMIT,
    );
    const tracks: Record<string, Track> = { ...state.tracks, [track.id]: track };
    const ids = Object.keys(tracks);
    if (ids.length > TRACK_CACHE_LIMIT) {
      const keep = new Set([...history.map((entry) => entry.id), ...Object.keys(state.liked)]);
      for (const id of ids) {
        if (!keep.has(id)) delete tracks[id];
        if (Object.keys(tracks).length <= TRACK_CACHE_LIMIT) break;
      }
    }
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
    const { history, tracks } = get();
    return history.map((entry) => tracks[entry.id]).filter((track): track is Track => Boolean(track));
  },

  clearHistory: () => {
    set({ history: [] });
    persist({ ...get(), history: [] });
  },

  exportJson: () => {
    const state = get();
    return JSON.stringify(
      {
        format: 'auralis-library',
        version: 1,
        exportedAt: new Date().toISOString(),
        liked: Object.values(state.liked),
        playlists: state.playlists,
        history: state.history,
        tracks: state.tracks,
      },
      null,
      2,
    );
  },

  importJson: (json) => {
    const parsed = JSON.parse(json) as {
      format?: string;
      liked?: Track[];
      playlists?: PlaylistLocal[];
      history?: { id: string; at: number }[];
      tracks?: Record<string, Track>;
    };
    if (parsed.format && parsed.format !== 'auralis-library') {
      throw new Error('That file is not an Auralis library export.');
    }
    const state = get();
    const liked = { ...state.liked };
    for (const track of parsed.liked ?? []) liked[track.id] = track;
    const playlists = [...state.playlists];
    for (const playlist of parsed.playlists ?? []) {
      if (!playlists.some((existing) => existing.id === playlist.id)) playlists.push(playlist);
    }
    const seen = new Set(state.history.map((entry) => entry.id));
    const history = [...state.history];
    for (const entry of parsed.history ?? []) {
      if (!seen.has(entry.id)) history.push(entry);
    }
    history.sort((a, b) => b.at - a.at);
    const tracks = { ...state.tracks, ...(parsed.tracks ?? {}) };
    set({ liked, playlists, history: history.slice(0, HISTORY_LIMIT), tracks });
    persist({ ...get(), liked, playlists, history: history.slice(0, HISTORY_LIMIT), tracks });
    return {
      likes: Object.keys(parsed.tracks ?? {}).length,
      playlists: parsed.playlists?.length ?? 0,
      history: parsed.history?.length ?? 0,
    };
  },
}));

export const useLibrary =
  (typeof window !== 'undefined' && window.__auralis_library_store__) || rawLibraryStore;

if (typeof window !== 'undefined') {
  window.__auralis_library_store__ = useLibrary;
}

export function playlistTracks(playlist: PlaylistLocal | undefined, tracks: Record<string, Track>): Track[] {
  if (!playlist) return [];
  return playlist.trackIds.map((id) => tracks[id]).filter((track): track is Track => Boolean(track));
}
