import { createAudioPlayer, setAudioModeAsync, type AudioPlayer, type AudioStatus } from 'expo-audio';
import { Platform } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { create } from 'zustand';
import { api } from './api';
import { openFile } from './device';
import { discard } from './downloads';
import { uniqueTracks, type RepeatMode, type Track } from './model';
import { playbackSource, type Source } from './offline';
import { adjacent, shuffled } from './queue';
import { notify, played, quality, useStore } from './store';

type State = {
  queue: Track[];
  original: Track[];
  index: number;
  track?: Track;
  repeat: RepeatMode;
  shuffle: boolean;
  playing: boolean;
  loading: boolean;
  failed: boolean;
  local: boolean;
  elapsed: number;
  duration: number;
};
const reset: State = {
  queue: [], original: [], index: 0, track: undefined, repeat: 'off', shuffle: false,
  playing: false, loading: false, failed: false, local: false, elapsed: 0, duration: 0,
};
export const usePlayer = create<State>(() => reset);
const { getState: get, setState: set } = usePlayer;
let player: AudioPlayer | undefined;
let task: AbortController | undefined;
let detach: (() => void) | undefined;
let source: Source | undefined;
let loadingTimer: ReturnType<typeof setTimeout>;

function disconnect() {
  task?.abort();
  clearTimeout(loadingTimer);
  detach?.();
  detach = undefined;
  player?.pause();
  player?.replace(null);
  source?.release?.();
  source = undefined;
}
export function stop() {
  disconnect();
  player?.clearLockScreenControls();
  player?.release();
  player = undefined;
  set(reset);
}
useStore.subscribe((s, p) => {
  if ((s.changing && !p.changing) || (get().local && p.downloads[get().track!.id] && !s.downloads[get().track!.id])) stop();
});

function canPlay(track: Track) {
  const { online, downloads } = useStore.getState();
  return !!downloads[track.id] || (track.playable && online);
}
function nextIndex(direction: 1 | -1, automatic: boolean) {
  const { queue, index, repeat } = get();
  return adjacent(queue, index, direction, repeat, automatic, canPlay);
}
function warmNext(signal: AbortSignal) {
  const { online, unmetered, downloads } = useStore.getState();
  if (!online || !unmetered) return;
  const track = get().queue[nextIndex(1, true)];
  if (!track || track === get().track || downloads[track.id]) return;
  void api.request(`/prefetch/${track.id}`, { method: 'POST', signal }).catch(() => undefined);
}

function meter(track: Track) {
  const client_id = randomUUID();
  const at = Date.now();
  let previous = 0, listened = 0, reported = -1;
  function report(completed = false) {
    if (reported === listened && !completed) return;
    played(track, {
      type: 'play', track_id: track.id, client_id, at, context: 'android',
      duration_ms: Math.round(get().duration * 1000), listened_ms: Math.round(listened * 1000), completed,
    }, reported < 0);
    reported = listened;
  }
  return {
    update(status: AudioStatus) {
      const delta = status.currentTime - previous;
      if (status.playing && delta > 0 && delta < 2) listened += delta;
      previous = status.currentTime;
      if (status.playing && (reported < 0 || listened - reported >= 30)) report();
      if (!status.playing && !status.isBuffering && reported >= 0) report(status.didJustFinish);
    },
    flush: () => { if (reported >= 0) report(); },
  };
}

async function start(index: number, retryAt?: number) {
  const track = get().queue[index];
  if (!track) return;
  disconnect();
  const { signal } = task = new AbortController();
  const { downloads, online } = useStore.getState();
  set({ index, track, duration: track.duration_ms / 1000, elapsed: 0, loading: true, playing: false, local: false, failed: false });
  const fail = () => {
    if (signal.aborted) return;
    disconnect();
    player?.clearLockScreenControls();
    set({ failed: true, loading: false, playing: false });
    notify(useStore.getState().online ? 'Playback failed. Tap play to retry.' : 'This song is not on this device.');
  };
  try {
    const selected = await playbackSource(track, downloads, online, async entry => {
      const file = await openFile(entry);
      if (!file && !signal.aborted) void discard(track.id);
      return file;
    }, () => api.media(track.id, 'stream', quality(), signal));
    if (signal.aborted) { selected.release?.(); return; }
    source = selected;
    const local = !selected.uri.includes('/api/v1/stream/');
    set({ local });
    if (!player) {
      await setAudioModeAsync({ shouldPlayInBackground: true, playsInSilentMode: true, interruptionMode: 'doNotMix' });
      if (signal.aborted) return;
      player = createAudioPlayer(null, { updateInterval: 500 });
    }
    const audio = player;
    const counter = meter(track);
    let ready = false;
    const status = (s: AudioStatus) => {
      if (signal.aborted) return;
      if (s.error) {
        if (!local && retryAt === undefined && useStore.getState().online) void start(get().index, get().elapsed);
        else fail();
        return;
      }
      if (!ready) {
        if (!s.isLoaded || s.didJustFinish) return;
        clearTimeout(loadingTimer);
        ready = true;
        if (retryAt) void audio.seekTo(retryAt).catch(() => undefined);
        warmNext(signal);
      }
      set({ playing: s.playing, loading: s.isBuffering, elapsed: Math.max(0, s.currentTime),
        duration: s.duration > 0 && Number.isFinite(s.duration) ? s.duration : get().duration });
      counter.update(s);
      if (s.didJustFinish) {
        const next = nextIndex(1, true);
        if (next >= 0) void start(next);
        else {
          disconnect();
          audio.clearLockScreenControls();
          set({ playing: false, elapsed: 0 });
        }
      }
    };
    // Media3 treats a normal 15-second range end as EOF after a seek; ask for continuous ranges
    // on Android only. Browsers choose their own ranges and cannot attach headers to an <audio>.
    audio.replace({ uri: selected.uri, headers: !local && Platform.OS === 'android' ? { 'X-KYUM-Range': 'continuous' } : undefined });
    const sub = audio.addListener('playbackStatusUpdate', status);
    detach = () => { sub.remove(); counter.flush(); };
    loadingTimer = setTimeout(fail, 40_000);
    audio.setActiveForLockScreen(true, { title: track.title, artist: track.artist.username },
      { showSeekBackward: true, showSeekForward: true });
    audio.play();
  } catch { fail(); }
}

export function play(items: Track[], index = 0, mix = false) {
  const selected = items[index];
  const original = uniqueTracks(items).filter(canPlay);
  const offset = original.findIndex(t => t.id === selected?.id);
  if (offset < 0) return notify(useStore.getState().online ? 'This track is unavailable.' : 'This song is not on this device.');
  const queue = mix ? shuffled(original, original[Math.floor(Math.random() * original.length)]) : original;
  set({ original, queue, shuffle: mix });
  void start(mix ? 0 : offset);
}
export function enqueue(track: Track) {
  const { original, queue } = get();
  if (!queue.length) return play([track]);
  if (!queue.some(t => t.id === track.id)) set({ original: [...original, track], queue: [...queue, track] });
  notify('Added to your queue');
}
export function jump(index: number) { void start(index); }
export function step(direction: 1 | -1) {
  if (direction < 0 && get().elapsed > 4) seek(0);
  else jump(nextIndex(direction, false));
}
export function toggleShuffle() {
  const { original, track, shuffle } = get();
  if (!track) return;
  const queue = shuffle ? original : shuffled(original, track);
  set({ queue, index: queue.indexOf(track), shuffle: !shuffle });
}
export function cycleRepeat() {
  set({ repeat: ({ off: 'all', all: 'one', one: 'off' } as const)[get().repeat] });
}
export function seek(seconds: number) {
  if (!player || !source || get().loading) return;
  const elapsed = Math.max(0, Math.min(seconds, get().duration));
  set({ elapsed });
  void player.seekTo(elapsed).catch(() => undefined);
}
export function pause() {
  if (get().loading) {
    disconnect();
    player?.clearLockScreenControls();
    set({ playing: false, loading: false });
  } else player?.pause();
}
export function toggle() {
  if (get().playing || get().loading) pause();
  else if (get().failed || !source || !player) jump(get().index);
  else player.play();
}
