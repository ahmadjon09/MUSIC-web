import { recordEvent } from '../lib/events';
/**
 * Player store — the single source of truth for playback.
 *
 * The audio element lives outside the store (see player.ts) so that React
 * re-renders never touch the media element. The store holds state and intents;
 * the engine executes them. Queue logic is pure so it can be unit-tested
 * without a browser.
 */

import { create } from 'zustand';
import type { RepeatMode, Track } from '../lib/types';

const STORAGE_KEY = 'auralis.player.v1';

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
   * Play a context that the page only knows as ids (server-rendered shelves).
   * Track objects for the neighbours are resolved lazily so a promise is returned.
   */
  playQueueByIds: (
    ids: string[],
    startIndex: number,
    context?: { label?: string; href?: string },
  ) => Promise<void>;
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
  addToQueue: (track: Track, position?: 'next' | 'end') => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  setQueue: (tracks: Track[]) => void;
  _setPlaying: (playing: boolean) => void;
  _setBuffering: (buffering: boolean) => void;
  _setTime: (time: number, duration: number) => void;
  _setError: (message: string | null) => void;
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
export function nextIndex(state: Pick<PlayerState, 'queue' | 'index' | 'repeat' | 'shuffle' | 'shuffleOrder'>, auto: boolean): number {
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

export function persistable(state: PlayerState): string {
  return JSON.stringify({
    queue: state.queue,
    savedAt: Date.now(),
    index: state.index,
    volume: state.volume,
    muted: state.muted,
    repeat: state.repeat,
    shuffle: state.shuffle,
    rate: state.rate,
    originLabel: state.originLabel,
    originHref: state.originHref,
  });
}

declare global {
  interface Window {
    /** One store per tab, shared by every island that mounts. */
    __auralis_player_store__?: typeof rawStore;
  }
}

const rawStore = create<PlayerStore>()((set, get) => ({
  ...initial,

  playTrack: (track, context) => {
    const state = get();
    if (context?.queue && context.queue.length > 0) {
      const startIndex = context.queue.findIndex((item) => item.id === track.id);
      const index = startIndex >= 0 ? startIndex : 0;
      set({
        queue: context.queue,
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
      set({
        index: existing,
        isPlaying: true,
        isBuffering: true,
        currentTime: 0,
        duration: 0,
        error: null,
      });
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
    const start = ids[Math.min(Math.max(0, startIndex), ids.length - 1)];
    if (!start) return;
    const { api } = await import('../lib/api');
    // Resolve only what is needed to start: the requested track first, then the
    // rest of the context in the background. Pressing play must not wait for 30
    // network round trips.
    const resolved = new Map<string, Track>();
    try {
      const first = await api.track(start);
      resolved.set(first.track.id, first.track);
    } catch {
      return;
    }
    const ordered = ids.map((id) => resolved.get(id)).filter((t): t is Track => Boolean(t));
    get().playQueue(ordered, 0, context);

    void Promise.all(
      ids.map(async (id) => {
        if (resolved.has(id)) return;
        try {
          const page = await api.track(id);
          resolved.set(id, page.track);
        } catch {
          /* a missing neighbour just shortens the queue */
        }
      }),
    ).then(() => {
      const full = ids.map((id) => resolved.get(id)).filter((t): t is Track => Boolean(t));
      const current = get().queue[get().index];
      if (!current || get().originLabel !== (context?.label ?? get().originLabel)) return;
      const state = get();
      const at = full.findIndex((t) => t.id === current.id);
      if (at >= 0 && full.length > state.queue.length) {
        set({ queue: full, index: at });
      }
    });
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
    if (!options?.auto && state.queue[state.index]) recordEvent(state.queue[state.index]!.id, 'skip');
    const index = nextIndex(state, options?.auto ?? false);
    if (index === -1) {
      set({ isPlaying: false, currentTime: 0, duration: 0 });
      return;
    }
    set({ index, currentTime: 0, duration: 0, isBuffering: true, error: null });
  },

  previous: () => {
    const state = get();
    // Behaviour that matches every music app users already know: a tap after
    // 3 seconds restarts the track instead of going back.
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
    set((state) => ({
      repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off',
    })),
  setRate: (rate) => set({ rate }),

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

  clearQueue: () => set({ queue: [], index: 0, isPlaying: false, currentTime: 0, duration: 0, error: null }),

  setQueue: (tracks) => set({ queue: tracks, index: Math.min(get().index, Math.max(0, tracks.length - 1)) }),

  _setPlaying: (isPlaying) => set({ isPlaying }),
  _setBuffering: (isBuffering) => set({ isBuffering }),
  _setTime: (currentTime, duration) => set({ currentTime, duration }),
  _setError: (error) => set({ error }),

  _hydrate: () => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PlayerState> & { queue?: unknown };
      const snapshot = parsed as unknown as { savedAt?: number; queue?: Track[]; index?: number };
      const queue = snapshot.savedAt && Date.now() - snapshot.savedAt < 8 * 60 * 60 * 1000 && Array.isArray(snapshot.queue)
        ? snapshot.queue.filter(t => t && typeof t.id === 'string' && t.artist && t.artwork) : [];
      set({
        queue,
        index: Math.min(Math.max(0, snapshot.index ?? 0), Math.max(0, queue.length - 1)),
        volume: typeof parsed.volume === 'number' ? parsed.volume : initial.volume,
        muted: Boolean(parsed.muted),
        repeat: (parsed.repeat as RepeatMode) ?? 'off',
        shuffle: Boolean(parsed.shuffle),
        rate: typeof parsed.rate === 'number' ? parsed.rate : 1,
        originLabel: typeof parsed.originLabel === 'string' ? parsed.originLabel : '',
        originHref: typeof parsed.originHref === 'string' ? parsed.originHref : undefined,
      });
    } catch {
      /* corrupt storage should never break playback */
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

export function currentTrack(state: PlayerState): Track | null {
  return state.queue[state.index] ?? null;
}
