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
const IMGBB_HOSTS = new Set(['i.ibb.co', 'ibb.co']);

/** A path or data address we may render, or null. */
export function ownImage(value: string | null | undefined): string | null {
  if (!value) return null;
  if (isForeign(value)) {
    try {
      const url = new URL(value, typeof location === 'undefined' ? undefined : location.href);
      if (url.protocol === 'https:' && IMGBB_HOSTS.has(url.hostname.toLowerCase())) return url.href;
      const allowed = [__API_BASE__, typeof location === 'undefined' ? '' : location.origin].filter(Boolean);
      if (!allowed.some((base) => new URL(base).origin === url.origin) || !/^\/api\/v1\/(art|avatar|profile\/photo|dm\/media)\//.test(url.pathname)) return null;
      return url.href;
    } catch { return null; }
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(value) || /^(?:data:image\/|blob:)/.test(value) ? value : null;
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
