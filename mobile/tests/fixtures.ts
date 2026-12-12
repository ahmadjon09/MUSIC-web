import type { Track } from '../src/core/model';

export function makeTrack(id: string, over: Partial<Track> = {}): Track {
  return {
    id, title: `Track ${id}`, duration_ms: 180_000, genre: 'pop', playable: true,
    artist: { id: '42', username: 'Nodira', permalink: 'nodira', avatar_url: null, verified: true },
    artwork: { small: null, medium: null, large: null, crop: null },
    playback_count: 0, likes_count: 0, reposts_count: 0, comment_count: 0, download_count: 0,
    created_at: null, display_date: null, description: '', tags: [], permalink_url: '',
    license: null, label: null, isrc: null, album: null, waveform_url: null, user_favorite: false,
    ...over,
  };
}
