/**
 * The bug this file exists for: pressing play on a new track started it at the
 * position the previous track had reached. The engine keeps one shared <audio>
 * element, so the fix has to prove that a track change wipes the old source, its
 * pending restore handler and its playhead before anything new is reported.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../src/lib/types';

type Listener = () => void;

class FakeAudio {
  listeners = new Map<string, Set<Listener>>();
  currentTime = 0;
  duration = 200;
  paused = true;
  ended = false;
  volume = 1;
  playbackRate = 1;
  preload = 'auto';
  crossOrigin: string | null = null;
  readyState = 0;
  error = null;
  buffered = { length: 0, end: () => 0 };
  private source = '';

  get currentSrc(): string {
    return this.source;
  }

  get src(): string {
    return this.source;
  }

  set src(value: string) {
    this.source = value;
    this.currentTime = 0;
  }

  addEventListener(type: string, listener: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }

  pause(): void {
    this.paused = true;
    this.emit('pause');
  }

  play(): Promise<void> {
    this.paused = false;
    this.emit('play');
    return Promise.resolve();
  }

  load(): void {
    this.currentTime = 0;
    this.readyState = 0;
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.source = '';
  }
}

function track(id: string): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: { id: '9', username: 'Tester', permalink: 'tester', avatar_url: null, verified: false },
    artwork: { small: null, medium: null, large: null, crop: null },
    duration_ms: 210_000,
    genre: null,
    playable: true,
    playback_count: 0,
    likes_count: 0,
    reposts_count: 0,
    comment_count: 0,
    download_count: 0,
    created_at: null,
    display_date: null,
    description: '',
    tags: [],
    permalink_url: '',
    license: null,
    label: null,
    isrc: null,
    album: null,
    waveform_url: null,
    user_favorite: false,
  };
}

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

let el: FakeAudio;
let engine: { mount: () => void };

beforeEach(async () => {
  vi.resetModules();
  el = new FakeAudio();
  const store = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  vi.stubGlobal('window', {
    __auralis_audio__: el,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    setInterval: () => 0,
    localStorage: store,
    sessionStorage: store,
  });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/resolve/')) {
      const id = url.split('/resolve/')[1] ?? '0';
      return Response.json({
        track_id: id,
        stream_url: `/api/v1/stream/${id}?sig=test`,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        duration_ms: 210_000,
        format: 'mp3',
        prefetch_url: null,
      });
    }
    if (url.includes('/prefetch/')) return Response.json({ status: 'cached' });
    return Response.json({ token: 'test-token', expires_at: Math.floor(Date.now() / 1000) + 3600 });
  });

  const engineModule = await import('../src/lib/player');
  const { AudioEngine } = engineModule;
  const created = new AudioEngine();
  created.mount();
  engine = created;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function playFirst(id: string) {
  const { usePlayer } = await import('../src/stores/player');
  usePlayer.getState().playTrack(track(id));
  await vi.waitFor(() => expect(el.currentSrc).toContain(`/stream/${id}`));
  el.duration = 210;
  el.emit('loadedmetadata');
}

describe('switching tracks', () => {
  it('starts the new track at zero even though the element still held the old playhead', async () => {
    const { usePlayer } = await import('../src/stores/player');
    await playFirst('111');

    el.currentTime = 90;
    el.emit('timeupdate');
    expect(usePlayer.getState().currentTime).toBe(90);

    usePlayer.getState().playTrack(track('222'));
    // The outgoing track keeps reporting progress while the ticket is in flight.
    el.currentTime = 91;
    el.emit('timeupdate');

    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/222'));
    expect(usePlayer.getState().currentTime).toBe(0);
    expect(usePlayer.getState().duration).toBe(0);
    expect(el.currentTime).toBe(0);
  });

  it('ignores position events that belong to the previous source', async () => {
    const { usePlayer } = await import('../src/stores/player');
    await playFirst('111');

    usePlayer.getState().playTrack(track('333'));
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/333'));

    // A queued timeupdate from the old source, arriving after the swap.
    el.currentTime = 120;
    el.emit('timeupdate');
    expect(usePlayer.getState().currentTime).toBe(0);

    // Once the new source reports metadata, live updates are trusted again.
    el.duration = 210;
    el.emit('loadedmetadata');
    el.currentTime = 4;
    el.emit('timeupdate');
    expect(usePlayer.getState().currentTime).toBe(4);
  });

  it('does not turn an external seek into a position for the next track', async () => {
    const { usePlayer } = await import('../src/stores/player');
    await playFirst('444');
    el.emit('loadedmetadata');

    usePlayer.getState().seek(50);
    el.currentTime = 50;
    el.emit('timeupdate');
    expect(usePlayer.getState().currentTime).toBe(50);

    usePlayer.getState().playTrack(track('555'));
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/555'));
    expect(el.currentTime).toBe(0);
    expect(usePlayer.getState().currentTime).toBe(0);
  });

  it('picks up a mounted volume without touching the playhead', async () => {
    const { usePlayer } = await import('../src/stores/player');
    await playFirst('666');

    usePlayer.getState().setVolume(0.4);
    expect(el.volume).toBeCloseTo(0.4);
    expect(usePlayer.getState().currentTime).toBe(0);
    expect(engine).toBeTruthy();
  });
});
