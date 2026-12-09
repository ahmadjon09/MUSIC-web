// @vitest-environment jsdom
/**
 * The bug this file began with: pressing play on a new track started it at the
 * position the previous track had reached. The engine keeps one shared <audio>
 * element, so the fix has to prove that a track change wipes the old source, its
 * pending restore handler and its playhead before anything new is reported.
 *
 * Below that, the behaviour the engine gained: real listening reports, looping a
 * single track, continuing when the queue runs out, waiting out a lost connection,
 * and the lock-screen card.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeNetwork, json, problem } from './fake-network';
import { makeTrack } from './helpers';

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
  readyState = 0;
  error: { code: number; message: string } | null = null;
  buffered = { length: 0, end: () => 0 };
  playCalls = 0;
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
    this.playCalls += 1;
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

const FUTURE = () => Math.floor(Date.now() / 1000) + 3600;

function resolveRoute() {
  return (call: { path: string }) => {
    const id = call.path.split('/resolve/')[1] ?? '0';
    return json({ track_id: id, stream_url: `/api/v1/stream/${id}?sig=test`, expires_at: FUTURE(), duration_ms: 210_000, format: 'mp3', prefetch_url: null });
  };
}

let el: FakeAudio;
let net: ReturnType<typeof fakeNetwork>;
let mod: {
  engine: { mount: () => void; ensureUpcoming: (force?: boolean) => Promise<void> };
  usePlayer: typeof import('../src/stores/player').usePlayer;
  outbox: typeof import('../src/lib/outbox').outbox;
  api: typeof import('../src/lib/api');
  useLibrary: typeof import('../src/stores/library').useLibrary;
};

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  el = new FakeAudio();
  (window as unknown as { __auralis_audio__: unknown }).__auralis_audio__ = el;
  delete (window as unknown as { __auralis_engine__?: unknown }).__auralis_engine__;
  delete (window as unknown as { __auralis_player_store__?: unknown }).__auralis_player_store__;
  net = fakeNetwork({
    'GET /api/v1/resolve/111': resolveRoute(),
    'GET /api/v1/resolve/222': resolveRoute(),
    'GET /api/v1/resolve/333': resolveRoute(),
    'GET /api/v1/resolve/444': resolveRoute(),
    'GET /api/v1/resolve/555': resolveRoute(),
    'GET /api/v1/resolve/666': resolveRoute(),
    'POST /api/v1/prefetch/222': json({ status: 'cached' }),
  });
  const api = await import('../src/lib/api');
  const { usePlayer } = await import('../src/stores/player');
  const { outbox } = await import('../src/lib/outbox');
  const { useLibrary } = await import('../src/stores/library');
  const { engine } = await import('../src/audio/engine');
  engine.mount();
  mod = { engine, usePlayer, outbox, api, useLibrary };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  delete (window as unknown as { __auralis_audio__?: unknown }).__auralis_audio__;
});

async function playFirst(id: string) {
  mod.usePlayer.getState().playTrack(makeTrack(id));
  await vi.waitFor(() => expect(el.currentSrc).toContain(`/stream/${id}`));
  el.duration = 210;
  el.emit('loadedmetadata');
}

/** Play `seconds` of normal playback on the fake element. */
function listen(seconds: number, from = 0) {
  for (let t = 0.25; t <= seconds + 1e-9; t += 0.25) {
    el.currentTime = from + t;
    el.emit('timeupdate');
  }
}

describe('switching tracks', () => {
  it('starts the new track at zero even though the element still held the old playhead', async () => {
    const { usePlayer } = mod;
    await playFirst('111');

    el.currentTime = 90;
    el.emit('timeupdate');
    expect(usePlayer.getState().currentTime).toBe(90);

    usePlayer.getState().playTrack(makeTrack('222'));
    // The outgoing track keeps reporting progress while the ticket is in flight.
    el.currentTime = 91;
    el.emit('timeupdate');

    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/222'));
    expect(usePlayer.getState().currentTime).toBe(0);
    expect(usePlayer.getState().duration).toBe(0);
    expect(el.currentTime).toBe(0);
  });

  it('ignores position events that belong to the previous source', async () => {
    const { usePlayer } = mod;
    await playFirst('111');

    usePlayer.getState().playTrack(makeTrack('333'));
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
    const { usePlayer } = mod;
    await playFirst('444');
    el.emit('loadedmetadata');

    usePlayer.getState().seek(50);
    el.currentTime = 50;
    el.emit('timeupdate');
    expect(usePlayer.getState().currentTime).toBe(50);

    usePlayer.getState().playTrack(makeTrack('555'));
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/555'));
    expect(el.currentTime).toBe(0);
    expect(usePlayer.getState().currentTime).toBe(0);
  });

  it('does not drag the element back to a stale time when something else touches the store mid-seek', async () => {
    // What a real browser showed: seek the element to 41s (the end of the song); it reports "waiting";
    // that flips the buffering flag in the store; the store still held the pre-seek 1s, and the
    // engine, taking that for a request from the progress bar, sought back to it.
    await playFirst('111');
    el.currentTime = 1;
    el.emit('timeupdate');
    expect(mod.usePlayer.getState().currentTime).toBe(1);
    el.currentTime = 41; // the element jumps (a seek the store has not heard about yet)
    mod.usePlayer.getState()._setBuffering(true); // …and an unrelated store update lands first
    expect(el.currentTime).toBe(41); // it must leave the element where it is
    el.emit('timeupdate');
    expect(mod.usePlayer.getState().currentTime).toBe(41);
  });

  it('still obeys a real seek request from the progress bar', async () => {
    await playFirst('111');
    el.currentTime = 10;
    el.emit('timeupdate');
    mod.usePlayer.getState().seek(120);
    expect(el.currentTime).toBe(120);
    mod.usePlayer.getState().seek(30);
    expect(el.currentTime).toBe(30);
  });

  it('Previous after three seconds restarts the song at zero', async () => {
    await playFirst('111');
    el.currentTime = 50;
    el.emit('timeupdate');
    mod.usePlayer.getState().previous();
    expect(el.currentTime).toBe(0);
  });

  it('picks up a changed volume without touching the playhead', async () => {
    await playFirst('666');
    mod.usePlayer.getState().setVolume(0.4);
    expect(el.volume).toBeCloseTo(0.4);
    expect(mod.usePlayer.getState().currentTime).toBe(0);
  });

  it('writes history only once a track actually starts streaming', async () => {
    await playFirst('111');
    expect(mod.useLibrary.getState().history.map((h) => h.id)).toEqual(['111']);
    el.currentTime = 30;
    el.emit('timeupdate');
    el.emit('seeked');
    expect(mod.useLibrary.getState().history).toHaveLength(1); // a seek must not reorder or re-add
  });
});

describe('coming back to the app', () => {
  it('carries on from where the listener left off, paused, instead of from the start', async () => {
    const track = makeTrack('111');
    localStorage.setItem('auralis.player.v1', JSON.stringify({ queue: [track], savedAt: Date.now(), index: 0, position: 42, volume: 0.5 }));
    vi.resetModules();
    const fresh = new FakeAudio();
    (window as unknown as { __auralis_audio__: unknown }).__auralis_audio__ = fresh;
    delete (window as unknown as { __auralis_engine__?: unknown }).__auralis_engine__;
    delete (window as unknown as { __auralis_player_store__?: unknown }).__auralis_player_store__;
    fakeNetwork({ 'GET /api/v1/resolve/111': resolveRoute() });
    const { engine } = await import('../src/audio/engine');
    const { usePlayer } = await import('../src/stores/player');
    engine.mount();
    await vi.waitFor(() => expect(fresh.currentSrc).toContain('/stream/111'));
    fresh.duration = 200;
    fresh.emit('loadedmetadata');
    expect(fresh.currentTime).toBe(42);
    expect(usePlayer.getState().currentTime).toBe(42);
    expect(fresh.playCalls).toBe(0); // restored, not started
    expect(usePlayer.getState().isPlaying).toBe(false);
  });
});

describe('what the account hears about listening', () => {
  async function signedIn() {
    mod.api.setAccountId('u1');
    mod.outbox.restore();
  }

  it('reports a track that played to the end as completed, with the time actually heard', async () => {
    await signedIn();
    await playFirst('111');
    listen(210);
    el.ended = true;
    el.emit('ended');
    await settle();
    const plays = mod.outbox.pending().filter((e) => e.type === 'play');
    const last = plays[plays.length - 1]!;
    expect(last).toMatchObject({ type: 'play', track_id: '111', completed: true, duration_ms: 210_000, listened_ms: 210_000, context: 'home' });
  });

  it('reports a skip as an incomplete listen of the track that was left', async () => {
    await signedIn();
    await playFirst('111');
    listen(12);
    mod.usePlayer.getState().playTrack(makeTrack('222'));
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/222'));
    const plays = mod.outbox.pending().filter((e) => e.type === 'play');
    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({ track_id: '111', completed: false, listened_ms: 12_000 });
  });

  it('does not count a seek as listening', async () => {
    await signedIn();
    await playFirst('111');
    listen(6);
    el.currentTime = 150;
    el.emit('seeked');
    listen(6, 150);
    mod.usePlayer.getState().playTrack(makeTrack('222'));
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/222'));
    expect(mod.outbox.pending()[0]).toMatchObject({ listened_ms: 12_000 });
  });

  it('records nothing for someone who is not signed in', async () => {
    await playFirst('111');
    listen(30);
    mod.usePlayer.getState().playTrack(makeTrack('222'));
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/222'));
    expect(mod.outbox.size).toBe(0);
  });
});

describe('looping one track', () => {
  it('restarts the element itself, instead of waiting on a store change that never comes', async () => {
    await playFirst('111');
    mod.usePlayer.getState().cycleRepeat(); // all
    mod.usePlayer.getState().cycleRepeat(); // one
    expect(mod.usePlayer.getState().repeat).toBe('one');
    const before = el.playCalls;
    el.currentTime = 209.9;
    el.ended = true;
    el.emit('ended');
    await settle();
    expect(el.currentTime).toBe(0);
    expect(el.playCalls).toBe(before + 1);
    expect(mod.usePlayer.getState().queue[mod.usePlayer.getState().index]?.id).toBe('111');
  });
});

describe('continuing when the queue runs out', () => {
  const more = [makeTrack('222'), makeTrack('333')];

  it('finds more like the track that was playing, so the music does not stop', async () => {
    net.set('GET /api/v1/tracks/111/related', json({ items: more, next_cursor: 'c2' }));
    await playFirst('111');
    el.ended = true;
    el.emit('ended');
    await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/222'));
    expect(mod.usePlayer.getState().queue.map((t) => t.id)).toEqual(['111', '222', '333']);
    expect(mod.usePlayer.getState().isPlaying).toBe(true);
  });

  it('falls back to picks seeded from the track when its related list adds nothing new', async () => {
    net.set('GET /api/v1/tracks/111/related', json({ items: [makeTrack('111')], next_cursor: null }));
    net.set('GET /api/v1/recommendations', json({ items: more, next_cursor: null }));
    await playFirst('111');
    await mod.engine.ensureUpcoming(true);
    expect(mod.usePlayer.getState().queue.map((t) => t.id)).toEqual(['111', '222', '333']);
    const sent = net.to('/api/v1/recommendations')[0]!;
    expect(sent.headers['x-session-token']).toBeDefined();
  });

  it('stops quietly at the end when the listener turned autoplay off', async () => {
    mod.usePlayer.getState().setAutoplay(false);
    await playFirst('111');
    el.ended = true;
    el.emit('ended');
    await settle();
    expect(net.to('/api/v1/tracks/111/related')).toHaveLength(0);
    expect(mod.usePlayer.getState().isPlaying).toBe(false);
  });

  it('adds nothing when autoplay is switched off while the request is still on its way', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    net.set('GET /api/v1/tracks/111/related', async () => {
      await gate;
      return json({ items: more, next_cursor: null });
    });
    await playFirst('111');
    await vi.waitFor(() => expect(mod.usePlayer.getState().extending).toBe(true));
    mod.usePlayer.getState().setAutoplay(false); // the listener finds the switch while it is fetching
    release();
    await vi.waitFor(() => expect(mod.usePlayer.getState().extending).toBe(false));
    expect(mod.usePlayer.getState().queue.map((t) => t.id)).toEqual(['111']);
  });

  it('does not reach for more while repeat is on', async () => {
    mod.usePlayer.getState().cycleRepeat();
    await playFirst('111');
    await mod.engine.ensureUpcoming(true);
    expect(net.to('/api/v1/tracks/111/related')).toHaveLength(0);
  });

  it('stops quietly, and backs off, when there is nothing more to find', async () => {
    net.set('GET /api/v1/tracks/111/related', json({ items: [], next_cursor: null }));
    net.set('GET /api/v1/recommendations', json({ items: [], next_cursor: null }));
    await playFirst('111');
    el.ended = true;
    el.emit('ended');
    await vi.waitFor(() => expect(mod.usePlayer.getState().isPlaying).toBe(false));
    const calls = net.calls.length;
    await mod.engine.ensureUpcoming(true); // inside the cool-down: no more requests
    expect(net.calls.length).toBe(calls);
  });

  it('survives the catalogue failing while looking for more', async () => {
    net.set('GET /api/v1/tracks/111/related', problem(503, 'upstream_unreachable'));
    net.set('GET /api/v1/recommendations', problem(503, 'upstream_unreachable'));
    await playFirst('111');
    el.ended = true;
    el.emit('ended');
    await vi.waitFor(() => expect(mod.usePlayer.getState().isPlaying).toBe(false));
    expect(mod.usePlayer.getState().extending).toBe(false);
  });
});

describe('a lost connection', () => {
  it('waits where it is instead of skipping through the queue, and says so plainly', async () => {
    net.set('GET /api/v1/resolve/222', () => {
      throw new TypeError('Failed to fetch');
    });
    mod.usePlayer.getState().playQueue([makeTrack('111'), makeTrack('222'), makeTrack('333')], 1);
    await vi.waitFor(() => expect(mod.usePlayer.getState().error).toMatch(/No connection/));
    expect(mod.usePlayer.getState().isPlaying).toBe(false);
    expect(mod.usePlayer.getState().queue[mod.usePlayer.getState().index]?.id).toBe('222'); // still here, not on 333
  });

  it('skips a track that is gone, with a friendly note', async () => {
    net.set('GET /api/v1/resolve/222', problem(404, 'not_found'));
    mod.usePlayer.getState().playQueue([makeTrack('222'), makeTrack('333')], 0);
    await vi.waitFor(() => expect(mod.usePlayer.getState().error).toMatch(/isn't available/));
    expect(mod.usePlayer.getState().error).not.toMatch(/404|not_found/);
  });

  it('stops retrying a source that keeps dying a few seconds in, and moves on', async () => {
    // What cold playback used to look like: the element starts, plays a moment,
    // then errors. Clearing the retry count on every `playing` turned that into an
    // endless retry of the same track; after the budget it must skip instead.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mod.usePlayer.getState().playQueue([makeTrack('111'), makeTrack('333')], 0);
      await vi.waitFor(() => expect(el.currentSrc).toContain('/stream/111'));

      for (let death = 0; death < 6; death += 1) {
        el.duration = 210;
        el.error = { code: 2, message: 'network' } as unknown as MediaError; // MEDIA_ERR_NETWORK
        el.emit('loadedmetadata');
        el.paused = false;
        el.emit('playing');
        el.emit('error');
        await vi.advanceTimersByTimeAsync(2000);
        await settle();
      }

      await vi.waitFor(() => expect(mod.usePlayer.getState().queue[mod.usePlayer.getState().index]?.id).toBe('333'));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the lock screen', () => {
  it('registers every transport control and shows what is playing', async () => {
    const handlers = new Map<string, unknown>();
    const session: Record<string, unknown> = { setActionHandler: (a: string, h: unknown) => handlers.set(a, h), setPositionState: vi.fn(), metadata: null, playbackState: 'none' };
    vi.stubGlobal('MediaMetadata', class { constructor(public init: Record<string, unknown>) {} });
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
    vi.resetModules();
    (window as unknown as { __auralis_audio__: unknown }).__auralis_audio__ = new FakeAudio();
    delete (window as unknown as { __auralis_engine__?: unknown }).__auralis_engine__;
    delete (window as unknown as { __auralis_player_store__?: unknown }).__auralis_player_store__;
    fakeNetwork({ 'GET /api/v1/resolve/111': resolveRoute(), 'GET /api/v1/art/111': () => new Response('cover-bytes', { headers: { 'content-type': 'image/png' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:cover', revokeObjectURL: () => undefined }));
    const { engine } = await import('../src/audio/engine');
    const { usePlayer } = await import('../src/stores/player');
    engine.mount();
    for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward', 'stop']) {
      expect(handlers.get(action), action).toBeTypeOf('function');
    }
    usePlayer.getState().playTrack(makeTrack('111', { title: 'Golden Hour' }));
    await vi.waitFor(() => expect((session.metadata as { init: { title: string } } | null)?.init.title).toBe('Golden Hour'));
    await vi.waitFor(() => expect((session.metadata as { init: { artwork: { src: string }[] } }).init.artwork[0]?.src).toBe('blob:cover'));
    // and the buttons on it drive the player
    (handlers.get('pause') as () => void)();
    expect(usePlayer.getState().isPlaying).toBe(false);
    (handlers.get('play') as () => void)();
    expect(usePlayer.getState().isPlaying).toBe(true);
    delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
  });

  it('tells the lock screen it is playing once sound starts, and paused when it is paused', async () => {
    const session: Record<string, unknown> = { setActionHandler: () => undefined, setPositionState: vi.fn(), metadata: null, playbackState: 'none' };
    vi.stubGlobal('MediaMetadata', class { constructor(public init: Record<string, unknown>) {} });
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
    vi.resetModules();
    const fresh = new FakeAudio();
    (window as unknown as { __auralis_audio__: unknown }).__auralis_audio__ = fresh;
    delete (window as unknown as { __auralis_engine__?: unknown }).__auralis_engine__;
    delete (window as unknown as { __auralis_player_store__?: unknown }).__auralis_player_store__;
    fakeNetwork({ 'GET /api/v1/resolve/111': resolveRoute(), 'GET /api/v1/art/111': () => new Response('x', { headers: { 'content-type': 'image/png' } }) });
    const { engine } = await import('../src/audio/engine');
    const { usePlayer } = await import('../src/stores/player');
    engine.mount();
    usePlayer.getState().playTrack(makeTrack('111'));
    await vi.waitFor(() => expect(fresh.currentSrc).toContain('/stream/111'));
    expect(session.playbackState).toBe('playing'); // at once: the listener just pressed play
    fresh.emit('playing');
    expect(session.playbackState).toBe('playing'); // and still, once sound is really coming out
    usePlayer.getState().pause();
    expect(session.playbackState).toBe('paused');
    delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
  });

  it('falls back to the cover address itself when the cover cannot be fetched, rather than showing none', async () => {
    const session: Record<string, unknown> = { setActionHandler: () => undefined, setPositionState: vi.fn(), metadata: null, playbackState: 'none' };
    vi.stubGlobal('MediaMetadata', class { constructor(public init: Record<string, unknown>) {} });
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
    vi.resetModules();
    (window as unknown as { __auralis_audio__: unknown }).__auralis_audio__ = new FakeAudio();
    delete (window as unknown as { __auralis_engine__?: unknown }).__auralis_engine__;
    delete (window as unknown as { __auralis_player_store__?: unknown }).__auralis_player_store__;
    fakeNetwork({ 'GET /api/v1/resolve/111': resolveRoute(), 'GET /api/v1/art/111': problem(503, 'upstream_unreachable') });
    const { engine } = await import('../src/audio/engine');
    const { usePlayer } = await import('../src/stores/player');
    engine.mount();
    usePlayer.getState().playTrack(makeTrack('111', { title: 'No Cover Today' }));
    await vi.waitFor(() => expect((session.metadata as { init: { title: string } } | null)?.init.title).toBe('No Cover Today'));
    await vi.waitFor(() => expect((session.metadata as { init: { artwork: { src: string }[] } }).init.artwork.length).toBeGreaterThan(0));
    expect((session.metadata as { init: { artwork: { src: string }[] } }).init.artwork[0]!.src).toMatch(/\/api\/v1\/art\/111\?s=lg$/);
    delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
  });

  it('pre-resolves the next track ticket so transitions happen without waiting on resolve', async () => {
    vi.resetModules();
    const fresh = new FakeAudio();
    (window as unknown as { __auralis_audio__: unknown }).__auralis_audio__ = fresh;
    delete (window as unknown as { __auralis_engine__?: unknown }).__auralis_engine__;
    delete (window as unknown as { __auralis_player_store__?: unknown }).__auralis_player_store__;
    let resolveSecondCalls = 0;
    fakeNetwork({
      'GET /api/v1/resolve/111': resolveRoute(),
      'GET /api/v1/resolve/222': () => {
        resolveSecondCalls += 1;
        return json({
          track_id: '222',
          stream_url: '/api/v1/stream/222?s=sid&exp=9999999999&sig=b',
          expires_at: Math.floor(Date.now() / 1000) + 600,
          duration_ms: 180_000,
          prefetch_url: '/api/v1/prefetch/222',
        });
      },
    });
    const { engine } = await import('../src/audio/engine');
    const { usePlayer } = await import('../src/stores/player');
    engine.mount();
    usePlayer.getState().playQueue([makeTrack('111'), makeTrack('222')], 0);
    await vi.waitFor(() => expect(fresh.currentSrc).toContain('/stream/111'));
    await vi.waitFor(() => expect(resolveSecondCalls).toBe(1));
    fresh.emit('ended');
    await vi.waitFor(() => expect(fresh.currentSrc).toContain('/stream/222'));
    expect(resolveSecondCalls).toBe(1);
  });
});
