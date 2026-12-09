/**
 * The queue and everything about playing it. Survives navigation because it
 * lives at the app root; survives a reload because the queue, the index and
 * the position are persisted — same contract as the old client, same idea:
 * the URL says where you are, this store says what is playing.
 */

import { create } from "zustand";
import type { Track } from "@/lib/types";
import {
  loadTrack,
  onAudio,
  pause,
  prefetchTrack,
  recover,
  resume,
  seek as seekElement,
  setVolume as setVolumeElement,
} from "@/audio/element";

export type RepeatMode = "off" | "queue" | "track";

interface PlayerState {
  queue: Track[];
  index: number;
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  error: string | null;

  /** Replace the queue and start at `startIndex`. */
  playAll: (tracks: Track[], startIndex?: number) => Promise<void>;
  /** Add tracks to the end of the queue (Shift-click behaviour, buttons). */
  enqueue: (tracks: Track[]) => void;
  /** Play a single track right after the current queue (used by cards). */
  playNext: (track: Track) => void;
  jumpTo: (index: number) => Promise<void>;
  next: (auto?: boolean) => Promise<void>;
  prev: () => Promise<void>;
  toggle: () => void;
  seek: (seconds: number) => void;
  setVolume: (value: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  clear: () => void;
}

const STORAGE_KEY = "kyum.player.v1";

interface Persisted {
  queue: Track[];
  index: number;
  position: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
}

function persist(state: PlayerState): void {
  if (typeof window === "undefined") return;
  try {
    const snapshot: Persisted = {
      queue: state.queue.slice(0, 200),
      index: state.index,
      position: state.position,
      volume: state.volume,
      shuffle: state.shuffle,
      repeat: state.repeat,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    /* quota / private mode */
  }
}

function readPersisted(): Partial<Persisted> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Persisted;
    if (!Array.isArray(parsed.queue) || parsed.queue.length === 0) return {};
    return parsed;
  } catch {
    return {};
  }
}

const saved = readPersisted();

export const usePlayer = create<PlayerState>((set, get) => {
  /** Load a track and start it; on failure move on rather than deadlock. */
  async function startAt(index: number, autoPlay = true): Promise<void> {
    const { queue } = get();
    const track = queue[index];
    if (!track) return;
    set({ index, loading: true, error: null, position: 0, duration: (track.duration_ms || 0) / 1000 });
    try {
      await loadTrack(track.id);
    } catch {
      set({ loading: false, error: "Treklarni yuklab bo'lmadi." });
      return;
    }
    if (autoPlay) resume();
    const nextTrack = queue[index + 1];
    if (nextTrack) prefetchTrack(nextTrack.id);
    persist(get());
  }

  return {
    queue: saved.queue ?? [],
    index: saved.index ?? 0,
    playing: false,
    loading: false,
    position: saved.position ?? 0,
    duration: 0,
    volume: saved.volume ?? 0.9,
    shuffle: saved.shuffle ?? false,
    repeat: saved.repeat ?? "off",
    error: null,

    async playAll(tracks, startIndex = 0) {
      if (tracks.length === 0) return;
      set({ queue: tracks, error: null });
      await startAt(Math.min(Math.max(0, startIndex), tracks.length - 1));
    },

    enqueue(tracks) {
      const { queue, index, playing } = get();
      const merged = [...queue, ...tracks];
      set({ queue: merged });
      if (!playing && queue.length === 0) void startAt(0, false);
      persist(get());
      void index;
    },

    playNext(track) {
      const { queue, index } = get();
      const at = queue.length === 0 ? 0 : index + 1;
      const merged = [...queue];
      merged.splice(at, 0, track);
      set({ queue: merged });
      if (queue.length === 0) void startAt(0, false);
      persist(get());
    },

    async jumpTo(index) {
      await startAt(index);
    },

    async next(auto = false) {
      const { queue, index, shuffle, repeat } = get();
      if (queue.length === 0) return;
      let target: number;
      if (shuffle && queue.length > 1) {
        do {
          target = Math.floor(Math.random() * queue.length);
        } while (target === index);
      } else {
        target = index + 1;
      }
      if (target >= queue.length) {
        if (repeat === "queue") target = 0;
        else if (auto && repeat === "track") target = index;
        else {
          set({ playing: false });
          pause();
          return;
        }
      }
      await startAt(target);
    },

    async prev() {
      const { index, position } = get();
      // Spotify contract: within the first 3 seconds, restart the track.
      if (position > 3 || index === 0) {
        seekElement(0);
        set({ position: 0 });
        if (!get().playing) resume();
        return;
      }
      await startAt(index - 1);
    },

    toggle() {
      const { playing, queue, index } = get();
      if (queue.length === 0) return;
      if (playing) {
        pause();
        set({ playing: false });
      } else if (queue[index]) {
        // Nothing loaded yet (fresh reload): load, then play.
        if (!get().loading && get().position === 0 && get().duration === 0) {
          void startAt(index);
        } else {
          resume();
        }
      }
    },

    seek(seconds) {
      seekElement(seconds);
      set({ position: seconds });
    },

    setVolume(value) {
      setVolumeElement(value);
      set({ volume: value });
      persist(get());
    },

    toggleShuffle() {
      set({ shuffle: !get().shuffle });
      persist(get());
    },

    cycleRepeat() {
      const order: RepeatMode[] = ["off", "queue", "track"];
      const nextMode = order[(order.indexOf(get().repeat) + 1) % order.length];
      set({ repeat: nextMode });
      persist(get());
    },

    clear() {
      pause();
      set({ queue: [], index: 0, playing: false, position: 0, duration: 0, loading: false });
      persist(get());
    },
  };
});

/* --- wire the element's events into the store (once, on the client) --- */
let wired = false;
function wire(): void {
  if (wired || typeof window === "undefined") return;
  wired = true;

  onAudio("time", (position) => usePlayer.setState({ position: position as number }));
  onAudio("duration", (duration) => usePlayer.setState({ duration: duration as number }));
  onAudio("state", (state) => {
    const playing = state === "playing";
    usePlayer.setState({ playing, loading: state === "loading" || (playing && usePlayer.getState().loading) });
    if (state === "playing") usePlayer.setState({ loading: false });
  });
  onAudio("ended", () => {
    const state = usePlayer.getState();
    const track = state.queue[state.index];
    // A natural end is a play: the API hears about it (account) or the local
    // history does (guest) — same event, two destinations, handled by library.
    void import("@/stores/library").then(({ useLibrary }) => useLibrary.getState().recordPlay(track));
    void state.next(true);
  });
  onAudio("error", () => {
    // Expired ticket or a blip: re-resolve, then back off, then give up.
    void recover("error");
  });
  onAudio("stalled", () => {
    void recover("stalled");
  });
  onAudio("failed", () => {
    const state = usePlayer.getState();
    const track = state.queue[state.index];
    // Say why the sound moved on: a silent skip looks like the app restarted the
    // track at 0:00 for no reason.
    if (track) {
      usePlayer.setState({ error: "Bu trekni ijro etib bo'lmadi. Keyingisiga o'tildi." });
      void import("@/stores/ui").then(({ useUi }) =>
        useUi.getState().toast("Bu trekni ijro etib bo'lmadi. Keyingisiga o'tildi."),
      );
    }
    state.next(true).catch(() => undefined);
  });
}
wire();
