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
