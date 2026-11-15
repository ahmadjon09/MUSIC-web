/**
 * Player store: the single source of truth for playback.
 *
 * The audio element lives outside the store (see audio/engine.ts) so React re-renders
 * never touch the media element. The store holds state and intents; the engine carries
 * them out. The queue logic here is pure so it can be tested without a browser.
 */

import { create } from 'zustand';
import { sanitizeTrack } from '../lib/sanitize';
import type { RepeatMode, Track } from '../lib/types';

const STORAGE_KEY = 'auralis.player.v1';
/** A queue saved longer ago than this is not what the listener expects to come back to. */
const RESUME_WINDOW_MS = 8 * 60 * 60 * 1000;
/** Tracks kept behind the playhead when the queue grows, so "previous" still works. */
export const KEEP_BEHIND = 30;
/** What is written to storage: a window around the playhead, not an unbounded session. */
const PERSIST_BEHIND = 20;
const PERSIST_AHEAD = 120;

export interface PlayerState {
  queue: Track[];
  index: number;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  repeat: RepeatMode;
  shuffle: boolean;
  rate: number;
  /** Keep going with similar music when the queue runs out. */
  autoplay: boolean;
  /** The engine is fetching more tracks to append. */
  extending: boolean;
  /**
   * The ids autoplay appended. They are the listener's queue only until they say otherwise:
   * turning autoplay off removes the ones not yet played, because "off" means the music stops
   * at the end of what they queued, however early the engine had already topped it up.
   */
  autoIds: string[];
  /** Order in which shuffled indices are played. Empty when shuffle is off. */
  shuffleOrder: number[];
  error: string | null;
  originLabel: string;
  originHref: string | undefined;
}

export interface PlayerActions {
  playTrack: (track: Track, context?: { queue?: Track[]; label?: string; href?: string }) => void;
  playQueue: (tracks: Track[], startIndex: number, context?: { label?: string; href?: string }) => void;
  /**
   * Play a context the page only knows as ids. The requested track starts at once; the
   * rest of the context follows from one batched request.
   */
  playQueueByIds: (ids: string[], startIndex: number, context?: { label?: string; href?: string }) => Promise<void>;
  toggle: () => void;
  play: () => void;
  pause: () => void;
  next: (options?: { auto?: boolean }) => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setRate: (rate: number) => void;
  setAutoplay: (on: boolean) => void;
  /** Jump to a track already in the queue and play it. */
  playIndex: (index: number) => void;
  addToQueue: (track: Track, position?: 'next' | 'end') => void;
  /** Append more tracks to the end of the queue. Returns how many were new. */
  extendQueue: (tracks: Track[]) => number;
  removeFromQueue: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  setQueue: (tracks: Track[]) => void;
  _setPlaying: (playing: boolean) => void;
  _setBuffering: (buffering: boolean) => void;
  _setTime: (time: number, duration: number) => void;
  _setError: (message: string | null) => void;
  _setExtending: (extending: boolean) => void;
  _hydrate: () => void;
}

export type PlayerStore = PlayerState & PlayerActions;

const initial: PlayerState = {
  queue: [],
  index: 0,
  isPlaying: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  volume: 0.85,
  muted: false,
  repeat: 'off',
  shuffle: false,
  rate: 1,
  autoplay: true,
  extending: false,
  autoIds: [],
  shuffleOrder: [],
  error: null,
  originLabel: '',
  originHref: undefined,
};

/** Fisher–Yates with an injectable RNG so tests are deterministic. */
export function buildShuffleOrder(length: number, current: number, random: () => number = Math.random): number[] {
  const order = Array.from({ length }, (_, i) => i).filter((i) => i !== current);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = order[i]!;
    const b = order[j]!;
    order[i] = b;
    order[j] = a;
  }
  return [current, ...order];
}

/** Index of the next track given repeat/shuffle state. -1 means "stop". */
export function nextIndex(
  state: Pick<PlayerState, 'queue' | 'index' | 'repeat' | 'shuffle' | 'shuffleOrder'>,
  auto: boolean,
): number {
  const { queue, index, repeat, shuffle, shuffleOrder } = state;
  if (queue.length === 0) return -1;
  if (repeat === 'one' && auto) return index;
  if (shuffle && shuffleOrder.length === queue.length) {
    const position = shuffleOrder.indexOf(index);
    const nextPosition = position + 1;
    if (nextPosition < shuffleOrder.length) return shuffleOrder[nextPosition]!;
    return repeat === 'all' ? shuffleOrder[0]! : -1;
  }
  if (index < queue.length - 1) return index + 1;
  return repeat === 'all' ? 0 : -1;
}

export function previousIndex(state: Pick<PlayerState, 'queue' | 'index' | 'repeat' | 'shuffle' | 'shuffleOrder'>): number {
  const { queue, index, repeat, shuffle, shuffleOrder } = state;
  if (queue.length === 0) return -1;
  if (shuffle && shuffleOrder.length === queue.length) {
    const position = shuffleOrder.indexOf(index);
    if (position > 0) return shuffleOrder[position - 1]!;
    return repeat === 'all' ? shuffleOrder[shuffleOrder.length - 1]! : 0;
  }
  if (index > 0) return index - 1;
  return repeat === 'all' ? queue.length - 1 : 0;
}

/** How many tracks are still to come after the current one (0 when the queue is about to run dry). */
export function tracksAhead(state: Pick<PlayerState, 'queue' | 'index' | 'shuffle' | 'shuffleOrder'>): number {
  const { queue, index, shuffle, shuffleOrder } = state;
  if (queue.length === 0) return 0;
  if (shuffle && shuffleOrder.length === queue.length) return Math.max(0, shuffleOrder.length - 1 - shuffleOrder.indexOf(index));
  return Math.max(0, queue.length - 1 - index);
}

/**
 * The state after appending `incoming`: tracks already queued are skipped, tracks far
 * behind the playhead are dropped (a long listening session must not grow the queue
 * and its saved copy without bound), and a shuffled queue keeps the order it had and
 * gains the new tracks in random order at its end.
 */
export function extendedQueue(
  state: Pick<PlayerState, 'queue' | 'index' | 'shuffle' | 'shuffleOrder'>,
  incoming: readonly Track[],
  random: () => number = Math.random,
): { queue: Track[]; index: number; shuffleOrder: number[]; added: number } {
  const seen = new Set(state.queue.map((track) => track.id));
  const fresh: Track[] = [];
  for (const track of incoming) {
    if (!track.playable || seen.has(track.id)) continue;
    seen.add(track.id);
    fresh.push(track);
  }
  if (fresh.length === 0) return { queue: state.queue, index: state.index, shuffleOrder: state.shuffleOrder, added: 0 };

  const drop = Math.max(0, state.index - KEEP_BEHIND);
  const queue = [...state.queue.slice(drop), ...fresh];
  const index = state.index - drop;
  if (!state.shuffle) return { queue, index, shuffleOrder: [], added: fresh.length };

  const kept = state.shuffleOrder.map((i) => i - drop).filter((i) => i >= 0);
  const firstNew = queue.length - fresh.length;
  const tail = Array.from({ length: fresh.length }, (_, i) => firstNew + i);
  for (let i = tail.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [tail[i], tail[j]] = [tail[j]!, tail[i]!];
  }
  const shuffleOrder = [...kept, ...tail];
  return { queue, index, shuffleOrder: shuffleOrder.length === queue.length ? shuffleOrder : buildShuffleOrder(queue.length, index, random), added: fresh.length };
}

export function persistable(state: PlayerState): string {
  const from = Math.max(0, state.index - PERSIST_BEHIND);
  return JSON.stringify({
    queue: state.queue.slice(from, state.index + PERSIST_AHEAD),
    savedAt: Date.now(),
    index: state.index - from,
    /** Where in the current song, so reopening the app carries on from there. */
    position: Math.round(state.currentTime),
    volume: state.volume,
    muted: state.muted,
    repeat: state.repeat,
    shuffle: state.shuffle,
    rate: state.rate,
    autoplay: state.autoplay,
    auto: state.autoIds,
    originLabel: state.originLabel,
    originHref: state.originHref,
  });
}

declare global {
  interface Window {
    /** One store per tab, shared by every module that imports it. */
    __auralis_player_store__?: typeof rawStore;
  }
}

const IDS_PER_LOOKUP = 60;

const rawStore = create<PlayerStore>()((set, get) => ({
  ...initial,

  playTrack: (track, context) => {
    const state = get();
    if (context?.queue && context.queue.length > 0) {
      const startIndex = context.queue.findIndex((item) => item.id === track.id);
      const index = startIndex >= 0 ? startIndex : 0;
      set({
        queue: context.queue,
        autoIds: [],
        index,
        isPlaying: true,
        isBuffering: true,
        currentTime: 0,
        duration: 0,
        error: null,
        originLabel: context.label ?? state.originLabel,
        originHref: context.href ?? state.originHref,
        shuffleOrder: state.shuffle ? buildShuffleOrder(context.queue.length, index) : [],
      });
      return;
    }
    // Not part of a context queue: insert after the current track.
    const queue = [...state.queue];
    const existing = queue.findIndex((item) => item.id === track.id);
    if (existing >= 0) {
      set({ index: existing, isPlaying: true, isBuffering: true, currentTime: 0, duration: 0, error: null });
      return;
    }
    const insertAt = queue.length === 0 ? 0 : state.index + 1;
    queue.splice(insertAt, 0, track);
    set({
      queue,
      index: insertAt,
      isPlaying: true,
      isBuffering: true,
      currentTime: 0,
      duration: 0,
      error: null,
      shuffleOrder: state.shuffle ? buildShuffleOrder(queue.length, insertAt) : [],
    });
  },

  playQueue: (tracks, startIndex, context) => {
    if (tracks.length === 0) return;
    const index = Math.min(Math.max(0, startIndex), tracks.length - 1);
    const state = get();
    set({
      queue: tracks,
      autoIds: [], // a new queue is the listener's own; nothing in it came from autoplay
      index,
      isPlaying: true,
      isBuffering: true,
      currentTime: 0,
      duration: 0,
      error: null,
      originLabel: context?.label ?? state.originLabel,
      originHref: context?.href ?? state.originHref,
      shuffleOrder: state.shuffle ? buildShuffleOrder(tracks.length, index) : [],
    });
  },

  playQueueByIds: async (ids, startIndex, context) => {
    if (ids.length === 0) return;
    const at = Math.min(Math.max(0, startIndex), ids.length - 1);
    const start = ids[at];
    if (!start) return;
    const { api } = await import('../lib/api');

    // Pressing play must not wait for the whole context: start with the one track that
    // was asked for (one small, cacheable request)…
    let first: Track;
    try {
      first = (await api.track(start)).track;
    } catch {
      return;
    }
    get().playQueue([first], 0, context);

    // …then fill in the rest from batched lookups, 60 ids a request, instead of one
    // request per neighbour.
    const wanted = ids.filter((id) => id !== first.id);
    const found = new Map<string, Track>([[first.id, first]]);
    try {
      for (let i = 0; i < wanted.length; i += IDS_PER_LOOKUP) {
        const page = await api.lookup(wanted.slice(i, i + IDS_PER_LOOKUP));
        for (const track of page.items) found.set(track.id, track);
      }
    } catch {
      /* a missing neighbour just shortens the queue */
    }
    const full = ids.map((id) => found.get(id)).filter((track): track is Track => Boolean(track));
    const state = get();
    const current = state.queue[state.index];
    // Only if the listener is still in this context: they may have moved on meanwhile.
    if (!current || current.id !== first.id || state.originLabel !== (context?.label ?? state.originLabel)) return;
    const position = full.findIndex((track) => track.id === current.id);
    if (position >= 0 && full.length > state.queue.length) {
      set({ queue: full, index: position, shuffleOrder: state.shuffle ? buildShuffleOrder(full.length, position) : [] });
    }
  },

  toggle: () => {
    const { isPlaying, queue } = get();
    if (queue.length === 0) return;
    set({ isPlaying: !isPlaying });
  },
  play: () => set((state) => (state.queue.length ? { isPlaying: true } : state)),
  pause: () => set({ isPlaying: false }),

  next: (options) => {
    const state = get();
    const index = nextIndex(state, options?.auto ?? false);
    if (index === -1) {
      set({ isPlaying: false, currentTime: 0, duration: 0 });
      return;
    }
    set({ index, currentTime: 0, duration: 0, isBuffering: true, error: null });
  },

  previous: () => {
    const state = get();
    // What every music app does: a tap after 3 seconds restarts the track instead of going back.
    if (state.currentTime > 3) {
      set({ currentTime: 0 });
      return;
    }
    const index = previousIndex(state);
    if (index === -1) return;
    set({ index, currentTime: 0, duration: 0, isBuffering: true, error: null });
  },

  seek: (seconds) => set({ currentTime: Math.max(0, seconds) }),
  setVolume: (volume) => set({ volume: Math.min(1, Math.max(0, volume)), muted: volume === 0 }),
  toggleMute: () => set((state) => ({ muted: !state.muted })),
  toggleShuffle: () => {
    const state = get();
    const shuffle = !state.shuffle;
    set({ shuffle, shuffleOrder: shuffle ? buildShuffleOrder(state.queue.length, state.index) : [] });
  },
  cycleRepeat: () =>
    set((state) => ({ repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off' })),
  setRate: (rate) => set({ rate }),
  setAutoplay: (autoplay) => {
    const state = get();
    if (autoplay || state.autoIds.length === 0) {
      set({ autoplay });
      return;
    }
    // Off: take out what autoplay queued and has not played yet. Everything after the playhead
    // that the listener put there themselves stays, and so does the track now playing.
    const auto = new Set(state.autoIds);
    const queue = state.queue.filter((track, position) => position <= state.index || !auto.has(track.id));
    set({
      autoplay,
      autoIds: [],
      queue,
      shuffleOrder: state.shuffle ? buildShuffleOrder(queue.length, state.index) : [],
    });
  },

  playIndex: (index) => {
    const state = get();
    if (index < 0 || index >= state.queue.length) return;
    if (index === state.index) {
      set({ isPlaying: true });
      return;
    }
    set({ index, isPlaying: true, isBuffering: true, currentTime: 0, duration: 0, error: null });
  },

  addToQueue: (track, position = 'end') => {
    const state = get();
    if (state.queue.some((item) => item.id === track.id)) {
      // Already queued: move the playhead to it rather than duplicating.
      const index = state.queue.findIndex((item) => item.id === track.id);
      set({ index });
      return;
    }
    const queue = [...state.queue];
    if (queue.length === 0) {
      set({ queue: [track], index: 0, isPlaying: false, currentTime: 0, duration: 0 });
      return;
    }
    const insertAt = position === 'next' ? state.index + 1 : queue.length;
    queue.splice(insertAt, 0, track);
    set({
      queue,
      index: insertAt <= state.index ? state.index + 1 : state.index,
      shuffleOrder: state.shuffle ? buildShuffleOrder(queue.length, state.index) : [],
    });
  },

  extendQueue: (tracks) => {
    const state = get();
    const result = extendedQueue(state, tracks);
    if (result.added === 0) return 0;
    const added = result.queue.slice(-result.added).map((track) => track.id);
    const stillQueued = new Set(result.queue.map((track) => track.id));
    const autoIds = [...state.autoIds, ...added].filter((id) => stillQueued.has(id));
    set({ queue: result.queue, index: result.index, shuffleOrder: result.shuffleOrder, autoIds });
    return result.added;
  },

  removeFromQueue: (index) => {
    const state = get();
    if (index < 0 || index >= state.queue.length) return;
    const queue = state.queue.filter((_, i) => i !== index);
    let nextCurrent = state.index;
    if (index < state.index) nextCurrent -= 1;
    else if (index === state.index) nextCurrent = Math.min(state.index, queue.length - 1);
    set({
      queue,
      index: Math.max(0, nextCurrent),
      isPlaying: queue.length > 0 ? state.isPlaying : false,
      shuffleOrder: state.shuffle ? buildShuffleOrder(queue.length, Math.max(0, nextCurrent)) : [],
    });
  },

  moveInQueue: (from, to) => {
    const state = get();
    if (from === to || from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length) return;
    const queue = [...state.queue];
    const [moved] = queue.splice(from, 1);
    if (!moved) return;
    queue.splice(to, 0, moved);
    let index = state.index;
    if (from === state.index) index = to;
    else if (from < state.index && to >= state.index) index -= 1;
    else if (from > state.index && to <= state.index) index += 1;
    set({ queue, index });
  },

  clearQueue: () => set({ queue: [], autoIds: [], index: 0, isPlaying: false, currentTime: 0, duration: 0, error: null, shuffleOrder: [] }),

  setQueue: (tracks) => set({ queue: tracks, index: Math.min(get().index, Math.max(0, tracks.length - 1)) }),

  _setPlaying: (isPlaying) => set({ isPlaying }),
  _setBuffering: (isBuffering) => set({ isBuffering }),
  _setTime: (currentTime, duration) => set({ currentTime, duration }),
  _setError: (error) => set({ error }),
  _setExtending: (extending) => set({ extending }),

  _hydrate: () => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<PlayerState> & { savedAt?: number; queue?: unknown[]; position?: number };
      const fresh = typeof saved.savedAt === 'number' && Date.now() - saved.savedAt < RESUME_WINDOW_MS;
      // Anything saved by an older version is cleaned: foreign image addresses are dropped.
      const queue = fresh && Array.isArray(saved.queue) ? saved.queue.map(sanitizeTrack).filter((t): t is Track => t !== null) : [];
      const position = typeof saved.position === 'number' && Number.isFinite(saved.position) && saved.position > 0 ? saved.position : 0;
      set({
        queue,
        index: Math.min(Math.max(0, saved.index ?? 0), Math.max(0, queue.length - 1)),
        currentTime: queue.length > 0 ? position : 0,
        volume: typeof saved.volume === 'number' ? Math.min(1, Math.max(0, saved.volume)) : initial.volume,
        muted: Boolean(saved.muted),
        repeat: saved.repeat === 'all' || saved.repeat === 'one' ? saved.repeat : 'off',
        shuffle: Boolean(saved.shuffle),
        rate: typeof saved.rate === 'number' && saved.rate >= 0.5 && saved.rate <= 2 ? saved.rate : 1,
        autoplay: saved.autoplay === undefined ? true : Boolean(saved.autoplay),
        autoIds: queue.length > 0 && Array.isArray((saved as { auto?: unknown }).auto) ? ((saved as { auto: unknown[] }).auto.filter((id) => typeof id === 'string') as string[]) : [],
        originLabel: typeof saved.originLabel === 'string' ? saved.originLabel : '',
        originHref: typeof saved.originHref === 'string' ? saved.originHref : undefined,
      });
      if (get().shuffle) set({ shuffleOrder: buildShuffleOrder(queue.length, get().index) });
    } catch {
      /* corrupt storage must never break playback */
    }
  },
}));

export const usePlayer: typeof rawStore =
  (typeof window !== 'undefined' && window.__auralis_player_store__) || rawStore;

if (typeof window !== 'undefined') {
  window.__auralis_player_store__ = usePlayer;
}

export function persistPlayer(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, persistable(usePlayer.getState()));
  } catch {
    /* ignore quota errors */
  }
}

export function currentTrack(state: Pick<PlayerState, 'queue' | 'index'>): Track | null {
  return state.queue[state.index] ?? null;
}

/**
 * Save the queue and settings as they change, so closing the tab (or the installed app)
 * and coming back finds the same music waiting. Structural changes (a new queue, a
 * track change, volume, repeat…) are saved within a moment; the position inside a song
 * changes four times a second and is saved at most every few seconds. The page being
 * hidden or closed always saves. Returns a function that stops it.
 */
export function installPlayerPersistence(store: typeof usePlayer = usePlayer, now: () => number = Date.now): () => void {
  const signature = (s: PlayerState) => [s.queue.length, s.queue[s.index]?.id, s.index, s.volume, s.muted, s.repeat, s.shuffle, s.rate, s.autoplay, s.originLabel].join('|');
  let last = signature(store.getState());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastWrite = 0;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    lastWrite = now();
    try {
      window.localStorage.setItem(STORAGE_KEY, persistable(store.getState()));
    } catch {
      /* quota: the next change tries again */
    }
  };
  const unsubscribe = store.subscribe((state) => {
    const next = signature(state);
    if (next !== last) {
      last = next;
      clearTimeout(timer);
      timer = setTimeout(write, 400);
    } else if (state.isPlaying && state.queue.length > 0 && now() - lastWrite > 5000 && timer === undefined) {
      timer = setTimeout(write, 0);
    }
  });
  const onHide = () => {
    if (document.visibilityState === 'hidden') write();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', write);
  return () => {
    unsubscribe();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', write);
  };
}
