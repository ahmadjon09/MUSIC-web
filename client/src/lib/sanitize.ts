/**
 * Keeps foreign addresses out of anything the browser renders.
 *
 * Everything the API publishes is a path on the API itself. Data saved by earlier
 * versions of the app (a library, a queue, a cached track page) can still carry
 * absolute image addresses of the places covers used to be fetched from. Rendering
 * one would contact a third-party host, which the Content-Security-Policy refuses
 * anyway, and would put that host's name in the page. They are dropped here instead,
 * and the cover falls back to the generated one.
 */
import type { Artwork, Track } from './types';

const isForeign = (value: unknown): boolean => typeof value === 'string' && /^(?:https?:)?\/\//i.test(value);

/** A path or data address we may render, or null. */
export function ownImage(value: string | null | undefined): string | null {
  if (!value || isForeign(value)) return null;
  return value;
}

export function sanitizeArtwork(art: Partial<Artwork> | null | undefined): Artwork {
  return {
    small: ownImage(art?.small),
    medium: ownImage(art?.medium),
    large: ownImage(art?.large),
    crop: ownImage(art?.crop),
  };
}

/** A copy of `track` that is safe to render. Returns null for anything that is not a track. */
export function sanitizeTrack(track: unknown): Track | null {
  if (!track || typeof track !== 'object') return null;
  const t = track as Partial<Track>;
  if (typeof t.id !== 'string' || typeof t.title !== 'string' || !t.artist || typeof t.artist !== 'object') return null;
  return {
    ...(t as Track),
    artwork: sanitizeArtwork(t.artwork),
    artist: { ...t.artist, avatar_url: ownImage(t.artist.avatar_url) },
    permalink_url: '',
    waveform_url: null,
  };
}
