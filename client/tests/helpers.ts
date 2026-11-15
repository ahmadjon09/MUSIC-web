import type { Track } from '../src/lib/types';

export function makeTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: { id: 'q1', username: 'Tester', permalink: 'tester', avatar_url: null, verified: false },
    artwork: { small: `/api/v1/art/${id}?s=sm`, medium: `/api/v1/art/${id}?s=md`, large: `/api/v1/art/${id}?s=lg`, crop: null },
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
    ...overrides,
  };
}
