import type { PlaylistLocal, Track } from '../../../client/src/lib/types';

export type {
  AccountEvent, AccountLibrary, AccountUser, Artist, AuthResponse, Genre, Lyrics,
  MeResponse, Playlist, PlaylistLocal, RecognitionResponse, RepeatMode, Session, StreamTicket, Track, TrackList,
} from '../../../client/src/lib/types';

export const isId = (id: unknown): id is string => typeof id === 'string' && /^(?:\d{1,20}|p[0-9a-f]{16})$/.test(id);
export const isOwner = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
export type Quality = 'high' | 'low';
export type Language = 'uz' | 'ru' | 'en';
export type Settings = { theme: 'system' | 'dark' | 'light'; language: Language; quality: Quality | 'auto' };
export const defaults: Settings = { theme: 'dark', language: 'uz', quality: 'auto' };

export const isTrack = (value: unknown): value is Track => {
  const t = value as Partial<Track> | null;
  return !!t && isId(t.id) && typeof t.title === 'string' && typeof t.artist?.username === 'string'
    && Number.isFinite(t.duration_ms) && typeof t.playable === 'boolean'
    && (t.genre == null || typeof t.genre === 'string');
};

export function isPlaylist(value: unknown): value is PlaylistLocal {
  const p = value as Partial<PlaylistLocal> | null;
  return !!p && typeof p.id === 'string' && /^pl_[\w-]{1,95}$/.test(p.id) && typeof p.name === 'string'
    && Array.isArray(p.trackIds) && p.trackIds.every(isId) && Number.isFinite(p.updatedAt);
}

export function uniqueTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter(track => {
    if (!isTrack(track) || seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
}

export function time(seconds: number) {
  const n = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

export const megabytes = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
