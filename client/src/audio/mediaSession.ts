/**
 * Lock-screen and notification controls (the Media Session API).
 *
 * The operating system draws the now-playing card itself: title, artist, cover, and
 * play / pause / previous / next / seek buttons. Browsers that lack the API simply do
 * not get one, and nothing here may throw.
 *
 * Cover art is the one subtle part. The OS fetches the artwork URL on its own, with
 * none of our request headers and not always with a Referer, so a route that checks
 * where an image request came from can refuse it and leave a blank card. Fetching the
 * cover ourselves and handing over a `blob:` URL sidesteps that, and means the card
 * works offline for a track that has already played.
 */
import { networkProfile } from '../lib/network';
import type { Track } from '../lib/types';

export interface SessionHandlers {
  play: () => void;
  pause: () => void;
  previous: () => void;
  next: () => void;
  seekTo: (seconds: number) => void;
  seekBy: (seconds: number) => void;
  stop: () => void;
}

const SIZES = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'];

function api(): MediaSession | null {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null;
}

export class MediaSessionBridge {
  private blobUrl: string | null = null;
  /** Bumped per track so a slow cover fetch for a skipped track is discarded. */
  private generation = 0;

  install(handlers: SessionHandlers): void {
    const session = api();
    if (!session) return;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* some actions are not supported in some browsers */
      }
    };
    set('play', handlers.play);
    set('pause', handlers.pause);
    set('previoustrack', handlers.previous);
    set('nexttrack', handlers.next);
    set('stop', handlers.stop);
    set('seekbackward', (details) => handlers.seekBy(-(details.seekOffset ?? 10)));
    set('seekforward', (details) => handlers.seekBy(details.seekOffset ?? 10));
    set('seekto', (details) => {
      if (typeof details.seekTime === 'number') handlers.seekTo(details.seekTime);
    });
  }

  /** Show `track` on the lock screen. Text first, immediately; the cover follows when it is ready. */
  async setTrack(track: Track | null): Promise<void> {
    const session = api();
    if (!session) return;
    const generation = ++this.generation;
    if (!track) {
      try {
        session.metadata = null;
      } catch {
        /* ignore */
      }
      this.releaseBlob();
      return;
    }
    const base = { title: track.title, artist: track.artist.username, album: track.album ?? track.genre ?? 'KYUM' };
    this.apply(base, []);

    // The lock screen is a thumbnail: its own size follows the connection, like every
    // other cover, instead of pulling the 600 px one over a weak link.
    const source = networkProfile().artworkSize === 600
      ? track.artwork.large ?? track.artwork.medium ?? track.artwork.crop ?? track.artwork.small
      : track.artwork.medium ?? track.artwork.crop ?? track.artwork.small ?? track.artwork.large;
    if (!source) return;
    const cover = await this.coverFor(source);
    if (generation !== this.generation) {
      if (cover.owned) URL.revokeObjectURL(cover.src);
      return; // the listener already moved on
    }
    this.releaseBlob();
    if (cover.owned) this.blobUrl = cover.src;
    this.apply(base, SIZES.map((sizes) => ({ src: cover.src, sizes, ...(cover.type ? { type: cover.type } : {}) })));
  }

  setPlaying(playing: boolean): void {
    const session = api();
    if (!session) return;
    try {
      session.playbackState = playing ? 'playing' : 'paused';
    } catch {
      /* ignore */
    }
  }

  setPosition(position: number, duration: number, rate: number): void {
    const session = api();
    if (!session || !Number.isFinite(duration) || duration <= 0) return;
    try {
      session.setPositionState({ duration, playbackRate: rate || 1, position: Math.min(Math.max(0, position), duration) });
    } catch {
      /* setPositionState is picky about its numbers; never fatal */
    }
  }

  private apply(base: { title: string; artist: string; album: string }, artwork: MediaImage[]): void {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ ...base, artwork });
    } catch {
      /* MediaMetadata unsupported */
    }
  }

  private async coverFor(url: string): Promise<{ src: string; owned: boolean; type?: string }> {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('cover');
      const blob = await response.blob();
      if (blob.size === 0) throw new Error('empty');
      return { src: URL.createObjectURL(blob), owned: true, type: blob.type || undefined };
    } catch {
      // Cross-origin without CORS, offline, or refused: let the OS try the address itself.
      return { src: new URL(url, location.href).href, owned: false };
    }
  }

  private releaseBlob(): void {
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = null;
  }
}
