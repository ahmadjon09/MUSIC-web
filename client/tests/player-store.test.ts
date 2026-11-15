// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { usePlayer } from '../src/stores/player';
import type { Track } from '../src/lib/types';

function track(id: string): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: { id: '9', username: 'Tester', permalink: 'tester', avatar_url: null, verified: false },
    artwork: { small: null, medium: null, large: null, crop: null },
    duration_ms: 240_000,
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

const store = () => usePlayer.getState();

beforeEach(() => {
  store().clearQueue();
  store().setVolume(0.85);
});

describe('position belongs to one track', () => {
  it('starts a new track at zero with no borrowed duration', () => {
    store().playTrack(track('a'));
    store()._setTime(95, 240);

    store().playTrack(track('b'));

    expect(store().queue[store().index]?.id).toBe('b');
    expect(store().currentTime).toBe(0);
    expect(store().duration).toBe(0);
  });

  it('resets position when the queue changes context', () => {
    store().playQueue([track('a'), track('b')], 0);
    store()._setTime(120, 240);

    store().playQueue([track('c'), track('d')], 1);

    expect(store().queue[store().index]?.id).toBe('d');
    expect(store().currentTime).toBe(0);
    expect(store().duration).toBe(0);
  });

  it('resets position on next and previous', () => {
    store().playQueue([track('a'), track('b'), track('c')], 0);
    store()._setTime(30, 240);

    store().next();
    expect(store().currentTime).toBe(0);
    expect(store().duration).toBe(0);
    expect(store().queue[store().index]?.id).toBe('b');

    store()._setTime(1, 240);
    store().previous();
    expect(store().queue[store().index]?.id).toBe('a');
    expect(store().currentTime).toBe(0);
  });

  it('restarts the current track instead of going back after three seconds', () => {
    store().playQueue([track('a'), track('b')], 1);
    store()._setTime(45, 240);

    store().previous();

    expect(store().queue[store().index]?.id).toBe('b');
    expect(store().currentTime).toBe(0);
  });

  it('clears everything when the queue is emptied', () => {
    store().playQueue([track('a')], 0);
    store()._setTime(60, 240);
    store().clearQueue();

    expect(store().queue).toEqual([]);
    expect(store().currentTime).toBe(0);
    expect(store().duration).toBe(0);
    expect(store().isPlaying).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Growing the queue (continuous playback)
// ---------------------------------------------------------------------------
import { KEEP_BEHIND, buildShuffleOrder, extendedQueue, nextIndex, persistable, tracksAhead } from '../src/stores/player';

const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => track(`t${from + i}`));
const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe('extending the queue', () => {
  it('appends new tracks and skips ones already queued', () => {
    const state = { queue: many(0, 3), index: 1, shuffle: false, shuffleOrder: [] as number[] };
    const out = extendedQueue(state, [...many(2, 3), ...many(10, 2)]);
    expect(out.queue.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't4', 't10', 't11']);
    expect(out.added).toBe(4);
    expect(out.index).toBe(1);
  });

  it('adds nothing, and changes nothing, when every track is already there', () => {
    const state = { queue: many(0, 3), index: 2, shuffle: false, shuffleOrder: [] as number[] };
    const out = extendedQueue(state, many(0, 3));
    expect(out.added).toBe(0);
    expect(out.queue).toBe(state.queue);
  });

  it('skips tracks that cannot be played', () => {
    const state = { queue: many(0, 1), index: 0, shuffle: false, shuffleOrder: [] as number[] };
    const blocked = { ...track('x'), playable: false };
    expect(extendedQueue(state, [blocked, track('y')]).queue.map((t) => t.id)).toEqual(['t0', 'y']);
  });

  it('never lists the same track twice even if the incoming list repeats it', () => {
    const state = { queue: many(0, 1), index: 0, shuffle: false, shuffleOrder: [] as number[] };
    const out = extendedQueue(state, [track('a'), track('a'), track('a')]);
    expect(out.queue.filter((t) => t.id === 'a')).toHaveLength(1);
  });

  it('drops tracks far behind the playhead so a long session cannot grow without bound', () => {
    const state = { queue: many(0, 100), index: 90, shuffle: false, shuffleOrder: [] as number[] };
    const out = extendedQueue(state, many(100, 20));
    expect(out.index).toBe(KEEP_BEHIND);
    expect(out.queue).toHaveLength(KEEP_BEHIND + 1 + 9 + 20); // behind + current + still ahead + new
    expect(out.queue[out.index]!.id).toBe('t90'); // the playhead still points at the same track
    expect(out.queue[0]!.id).toBe(`t${90 - KEEP_BEHIND}`);
  });

  it('keeps a shuffled queue in the order it had and shuffles only the new tracks onto the end', () => {
    const queue = many(0, 5);
    const order = buildShuffleOrder(5, 2, seeded(3));
    const out = extendedQueue({ queue, index: 2, shuffle: true, shuffleOrder: order }, many(5, 4), seeded(9));
    expect(out.shuffleOrder.slice(0, 5)).toEqual(order); // what was already planned is untouched
    expect([...out.shuffleOrder].sort((a, b) => a - b)).toEqual(Array.from({ length: 9 }, (_, i) => i)); // a permutation
    expect(new Set(out.shuffleOrder.slice(5))).toEqual(new Set([5, 6, 7, 8]));
  });

  it('remaps a shuffled order consistently when old tracks are trimmed away', () => {
    const queue = many(0, 80);
    const order = buildShuffleOrder(80, 60, seeded(5));
    const out = extendedQueue({ queue, index: 60, shuffle: true, shuffleOrder: order }, many(80, 10), seeded(2));
    expect(out.shuffleOrder).toHaveLength(out.queue.length);
    expect([...out.shuffleOrder].sort((a, b) => a - b)).toEqual(Array.from({ length: out.queue.length }, (_, i) => i));
    expect(out.shuffleOrder[0]).toBeDefined();
  });

  it('gives the player something to continue with once the end is reached', () => {
    useDirect();
    store().playQueue(many(0, 2), 1);
    expect(nextIndex(store(), true)).toBe(-1); // the end of the queue: this is where it would stop
    expect(store().extendQueue(many(5, 3))).toBe(3);
    expect(nextIndex(store(), true)).toBe(2);
  });

  it('counts how many tracks are still to come', () => {
    useDirect();
    store().playQueue(many(0, 5), 1);
    expect(tracksAhead(store())).toBe(3);
    store().playQueue(many(0, 5), 4);
    expect(tracksAhead(store())).toBe(0);
    expect(tracksAhead({ queue: [], index: 0, shuffle: false, shuffleOrder: [] })).toBe(0);
  });
});

function useDirect() {
  store().clearQueue();
  if (store().shuffle) store().toggleShuffle();
}

describe('autoplay: what it added, and what turning it off takes back', () => {
  /** A queue the listener made (t0..t2, playing the last) that autoplay then topped up (a0..a3). */
  function toppedUp() {
    store().playQueue(many(0, 3), 2);
    const asAuto = Array.from({ length: 4 }, (_, i) => track(`a${i}`));
    expect(store().extendQueue(asAuto)).toBe(4);
  }

  it('remembers which tracks autoplay appended', () => {
    toppedUp();
    expect(store().autoIds).toEqual(['a0', 'a1', 'a2', 'a3']);
    expect(store().queue.map((t) => t.id)).toEqual(['t0', 't1', 't2', 'a0', 'a1', 'a2', 'a3']);
  });

  it('turning it off takes out what has not been played, and the music then ends where the listener queued it', () => {
    toppedUp();
    store().setAutoplay(false);
    expect(store().queue.map((t) => t.id)).toEqual(['t0', 't1', 't2']);
    expect(store().index).toBe(2);
    expect(store().autoIds).toEqual([]);
    store().next({ auto: true }); // the end of the queue
    expect(store().isPlaying).toBe(false);
  });

  it('keeps the track that is playing even if autoplay added it, and anything the listener put after it', () => {
    toppedUp(); // t0 t1 t2 | a0 a1 a2 a3, playing t2
    store().addToQueue(track('mine'), 'end'); // t0 t1 t2 a0 a1 a2 a3 mine
    store().playIndex(3); // the listener taps a0, which autoplay added
    store().setAutoplay(false);
    expect(store().queue.map((t) => t.id)).toEqual(['t0', 't1', 't2', 'a0', 'mine']);
    expect(store().queue[store().index]!.id).toBe('a0');
  });

  it('keeps what the listener queued themselves', () => {
    store().playQueue(many(0, 3), 0);
    store().addToQueue(track('mine'), 'end');
    store().extendQueue([track('a0'), track('a1')]);
    store().setAutoplay(false);
    expect(store().queue.map((t) => t.id)).toEqual(['t0', 't1', 't2', 'mine']);
  });

  it('turning it back on changes nothing already queued', () => {
    toppedUp();
    store().setAutoplay(true);
    expect(store().queue).toHaveLength(7);
    expect(store().autoIds).toHaveLength(4);
  });

  it('a new queue is the listener\'s own: nothing from before counts as autoplay any more', () => {
    toppedUp();
    store().playQueue(many(10, 3), 0);
    expect(store().autoIds).toEqual([]);
    store().setAutoplay(false);
    expect(store().queue).toHaveLength(3);
    store().setAutoplay(true);
  });

  it('forgets ids that have dropped out of a long queue', () => {
    store().playQueue(many(0, 300), 299);
    store().extendQueue(Array.from({ length: 5 }, (_, i) => track(`a${i}`)));
    expect(store().autoIds.every((id) => store().queue.some((t) => t.id === id))).toBe(true);
  });

  it('survives a reload: the saved queue says which tracks were autoplay\'s', () => {
    toppedUp();
    expect(JSON.parse(persistable(store())).auto).toEqual(['a0', 'a1', 'a2', 'a3']);
  });

  it('clearing the queue clears the memory of it too', () => {
    toppedUp();
    store().clearQueue();
    expect(store().autoIds).toEqual([]);
  });
});

describe('what is saved for the next visit', () => {
  it('writes a window around the playhead, not a whole marathon session', () => {
    useDirect();
    store().playQueue(many(0, 600), 300);
    const saved = JSON.parse(persistable(store()));
    expect(saved.queue.length).toBeLessThanOrEqual(141);
    expect(saved.queue[saved.index].id).toBe('t300');
  });

  it('remembers autoplay', () => {
    store().setAutoplay(false);
    expect(JSON.parse(persistable(store())).autoplay).toBe(false);
    store().setAutoplay(true);
  });
});

describe('restoring a saved session', () => {
  it('cleans tracks saved by an older version: foreign image addresses are dropped', () => {
    const old = { ...track('p0123456789abcdef'), artwork: { small: 'https://cdn.example.test/a.jpg', medium: '/api/v1/art/x?s=md', large: null, crop: null } };
    localStorage.setItem('auralis.player.v1', JSON.stringify({ queue: [old, { junk: true }, null], savedAt: Date.now(), index: 0, volume: 2, rate: 9, repeat: 'sideways' }));
    store().clearQueue();
    store()._hydrate();
    expect(store().queue).toHaveLength(1);
    expect(store().queue[0]!.artwork.small).toBeNull();
    expect(store().queue[0]!.artwork.medium).toBe('/api/v1/art/x?s=md');
    expect(store().volume).toBe(1); // clamped
    expect(store().rate).toBe(1); // out of range: default
    expect(store().repeat).toBe('off');
  });

  it('does not bring back a queue from yesterday', () => {
    localStorage.setItem('auralis.player.v1', JSON.stringify({ queue: [track('a')], savedAt: Date.now() - 9 * 3600_000, index: 0 }));
    store().clearQueue();
    store()._hydrate();
    expect(store().queue).toEqual([]);
  });

  it('survives corrupt storage', () => {
    localStorage.setItem('auralis.player.v1', '{not json');
    store().clearQueue();
    expect(() => store()._hydrate()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Saving the session
// ---------------------------------------------------------------------------
import { vi } from 'vitest';
import { installPlayerPersistence } from '../src/stores/player';

describe('saving the session as it changes', () => {
  const saved = () => JSON.parse(localStorage.getItem('auralis.player.v1') ?? 'null');

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useDirect();
  });

  it('saves a new queue within a moment, with where in the song the listener is', async () => {
    const stop = installPlayerPersistence();
    store().playQueue(many(0, 5), 2);
    expect(saved()).toBeNull(); // not synchronously: a burst of changes becomes one write
    await vi.advanceTimersByTimeAsync(500);
    expect(saved().queue.length).toBe(5);
    expect(saved().queue[saved().index].id).toBe('t2');
    stop();
  });

  it('saves the position inside a song at most every few seconds, not four times a second', async () => {
    let clock = 1_000_000;
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const stop = installPlayerPersistence(usePlayer, () => clock);
    store().playQueue(many(0, 3), 0);
    await vi.advanceTimersByTimeAsync(500);
    setItem.mockClear();
    for (let t = 1; t <= 40; t += 1) {
      clock += 250;
      store()._setTime(t * 0.25, 200);
      await vi.advanceTimersByTimeAsync(10);
    }
    const writes = setItem.mock.calls.filter(([k]) => k === 'auralis.player.v1').length;
    expect(writes).toBeGreaterThanOrEqual(1);
    expect(writes).toBeLessThanOrEqual(3); // ten seconds of progress: a couple of writes, not forty
    stop();
  });

  it('saves immediately when the page is hidden or closed, so nothing is lost', () => {
    const stop = installPlayerPersistence();
    store().playQueue(many(0, 2), 1);
    store()._setTime(77, 200);
    window.dispatchEvent(new Event('pagehide'));
    expect(saved().position).toBe(77);
    expect(saved().queue[saved().index].id).toBe('t1');
    stop();
  });

  it('stops saving once stopped', async () => {
    const stop = installPlayerPersistence();
    stop();
    store().playQueue(many(0, 2), 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved()).toBeNull();
  });

  it('brings the queue and the position back on the next launch', () => {
    store().playQueue(many(0, 4), 2);
    store()._setTime(61.4, 200);
    localStorage.setItem('auralis.player.v1', persistable(store()));
    store().clearQueue();
    store()._hydrate();
    expect(store().queue.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3']);
    expect(store().index).toBe(2);
    expect(store().currentTime).toBe(61);
    expect(store().isPlaying).toBe(false); // sound never starts on its own
  });

  it('ignores a nonsense saved position', () => {
    localStorage.setItem('auralis.player.v1', JSON.stringify({ queue: [track('a')], savedAt: Date.now(), index: 0, position: 'soon' }));
    store().clearQueue();
    store()._hydrate();
    expect(store().currentTime).toBe(0);
  });
});
