import { describe, expect, it } from 'vitest';
import { isExhausted, mergeTracks } from '../src/lib/pages';
import type { Track } from '../src/lib/types';

function track(id: string): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: { id: '9', username: 'Tester', permalink: 'tester', avatar_url: null, verified: false },
    artwork: { small: null, medium: null, large: null, crop: null },
    duration_ms: 200_000,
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

describe('appending a page', () => {
  it('keeps order and drops repeats across pages', () => {
    const first = [track('1'), track('2')];
    const merged = mergeTracks(first, [track('2'), track('3')]);
    expect(merged.map((item) => item.id)).toEqual(['1', '2', '3']);
  });

  it('returns the same array when a page adds nothing', () => {
    const existing = [track('1')];
    expect(mergeTracks(existing, [track('1')])).toBe(existing);
    expect(mergeTracks(existing, [])).toBe(existing);
  });

  it('handles a page that repeats itself', () => {
    const merged = mergeTracks([], [track('1'), track('1'), track('2')]);
    expect(merged.map((item) => item.id)).toEqual(['1', '2']);
  });
});

describe('when to stop scrolling', () => {
  it('stops on a missing cursor', () => {
    expect(isExhausted([track('1')], [track('2')], null)).toBe(true);
  });

  it('stops when a page brings nothing new, even with a cursor', () => {
    expect(isExhausted([track('1')], [track('1')], 'cursor-2')).toBe(true);
  });

  it('keeps going while there is fresh material', () => {
    expect(isExhausted([track('1')], [track('2')], 'cursor-2')).toBe(false);
  });
});
