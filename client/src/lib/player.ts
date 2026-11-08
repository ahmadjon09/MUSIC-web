/**
 * Audio engine.
 *
 * One persistent <audio> element for the entire application, surviving route
 * changes, ClientRouter swaps, and island remounts.
 *
 * Responsibilities:
 *  - resolve a signed stream URL for the current track (and refresh it when it
 *    expires mid-playback, resuming at the same position);
 *  - keep the store in sync with media events;
 *  - preload the next track and prefetch its resolve on the server;
 *  - wire the Media Session API;
 *  - ensure playback NEVER stops during client page navigation.
 */

import { api, absoluteStreamUrl, ApiError } from './api';
import { usePlayer, currentTrack, type PlayerStore } from '../stores/player';
import type { StreamTicket } from './types';

type Listener = () => void;

const RESOLVE_REFRESH_MARGIN = 45_000; // refresh a signed URL this long before expiry

declare global {
  interface Window {
    __auralis_audio__?: HTMLAudioElement;
    __auralis_engine__?: AudioEngine;
  }
}

export class AudioEngine {
  private el: HTMLAudioElement | null = null;
  private listeners = new Set<Listener>();
  private activeTrackId: string | null = null;
  private ticket: StreamTicket | null = null;
  private resolvingFor: string | null = null;
  private preloaded: { id: string; el: HTMLAudioElement } | null = null;
  private unsubscribe: (() => void) | null = null;
  private refreshing = false;
  private isMounted = false;

  /** Must be called once, from the player island's effect. */
  mount(): void {
    if (this.isMounted && this.el) {
      this.subscribeToStore();
      return;
    }

    let audio: HTMLAudioElement;
    if (typeof window !== 'undefined' && window.__auralis_audio__) {
      audio = window.__auralis_audio__;
    } else {
      audio = new Audio();
      audio.preload = 'auto';
      audio.crossOrigin = 'anonymous'; // enables the visualiser's Web Audio tap
      if (typeof window !== 'undefined') {
        window.__auralis_audio__ = audio;
      }
    }
    this.el = audio;
    this.isMounted = true;

    // Attach media listeners only once per audio element
    if (typeof (audio as unknown as { _auralisBound?: boolean })._auralisBound === 'undefined') {
      (audio as unknown as { _auralisBound?: boolean })._auralisBound = true;

      audio.addEventListener('play', () => this.state._setPlaying(true));
      audio.addEventListener('pause', () => {
        if (!audio.ended) this.state._setPlaying(false);
      });
      audio.addEventListener('waiting', () => this.state._setBuffering(true));
      audio.addEventListener('playing', () => this.state._setBuffering(false));
      audio.addEventListener('canplay', () => this.state._setBuffering(false));
      audio.addEventListener('timeupdate', () => {
        this.state._setTime(audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : 0);
      });
      audio.addEventListener('durationchange', () => {
        this.state._setTime(audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : 0);
      });
      audio.addEventListener('ended', () => this.state.next({ auto: true }));
      audio.addEventListener('error', () => this.handleMediaError());
    }

    usePlayer.getState()._hydrate();
    this.applyVolume();
    this.applyRate();
    this.installMediaSession();
    this.subscribeToStore();
    this.syncToStore();
  }

  unmount(): void {
    // NOTE: In an SPA with page transitions, unmount must NEVER pause the ongoing playback!
    // We only clean up external subscribers, not the audio element.
    this.listeners.clear();
  }

  subscribe(callback: Listener): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private get state(): PlayerStore {
    return usePlayer.getState();
  }

  /** React to store intents. Compares against the last rendered state. */
  private subscribeToStore(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }

    let lastIndex = this.state.index;
    let lastQueueLength = this.state.queue.length;
    let lastIsPlaying = this.state.isPlaying;
    let lastTrackId = currentTrack(this.state)?.id ?? null;
    let lastSeekTarget: number | null = null;
    let lastVolume = this.state.volume;
    let lastMuted = this.state.muted;
    let lastRate = this.state.rate;

    this.unsubscribe = usePlayer.subscribe((state) => {
      const track = currentTrack(state);
      const trackId = track?.id ?? null;

      if (trackId !== lastTrackId || state.index !== lastIndex || state.queue.length !== lastQueueLength) {
        lastTrackId = trackId;
        lastIndex = state.index;
        lastQueueLength = state.queue.length;
        this.notify();
        if (track) void this.load(track.id, { autoplay: state.isPlaying, startAt: 0 });
        else this.el?.pause();
      }

      if (state.isPlaying !== lastIsPlaying) {
        lastIsPlaying = state.isPlaying;
        if (state.isPlaying) {
          void this.el?.play().catch(() => this.state._setBuffering(false));
        } else {
          this.el?.pause();
        }
        this.updatePositionState();
      }

      if (Math.abs(state.currentTime - (this.el?.currentTime ?? 0)) > 0.5 && state.isPlaying === lastIsPlaying) {
        // External seek request (progress bar, lyrics line, keyboard).
        if (this.el && state.currentTime !== lastSeekTarget) {
          lastSeekTarget = state.currentTime;
          this.el.currentTime = state.currentTime;
          this.updatePositionState();
        }
      }

      if (state.volume !== lastVolume || state.muted !== lastMuted) {
        lastVolume = state.volume;
        lastMuted = state.muted;
        this.applyVolume();
      }
      if (state.rate !== lastRate) {
        lastRate = state.rate;
        this.applyRate();
      }
    });
  }

  /** Initial reconciliation after mount/hydration. */
  private syncToStore(): void {
    const state = this.state;
    const track = currentTrack(state);

    // If audio is already playing the current track, leave it running seamlessly!
    if (this.el && !this.el.paused && this.activeTrackId === track?.id) {
      this.notify();
      return;
    }

    if (track && (!this.activeTrackId || this.activeTrackId !== track.id)) {
      void this.load(track.id, { autoplay: state.isPlaying, startAt: state.currentTime });
    }
    this.notify();
  }

  private applyVolume(): void {
    if (!this.el) return;
    const { volume, muted } = this.state;
    this.el.volume = muted ? 0 : volume;
  }

  private applyRate(): void {
    if (!this.el) return;
    this.el.playbackRate = this.state.rate;
  }

  /**
   * Load a track: resolve a fresh signed URL, point the element at it, and
   * restore position. Safe to call repeatedly for the same id.
   */
  async load(trackId: string, options: { autoplay: boolean; startAt?: number }): Promise<void> {
    if (!this.el) return;
    if (this.activeTrackId === trackId && this.ticket && this.ticket.expires_at * 1000 > Date.now()) {
      if (options.autoplay && this.el.paused) void this.el.play().catch(() => undefined);
      return;
    }
    if (this.resolvingFor === trackId) return;
    this.resolvingFor = trackId;
    this.state._setBuffering(true);
    this.state._setError(null);

    try {
      const ticket = await api.resolve(trackId);
      if (currentTrack(this.state)?.id !== trackId) return; // user moved on
      this.activeTrackId = trackId;

      // History is written here, not on every play() call: a resume or a seek
      // must not reorder "recently played". Only a track that actually starts
      // streaming counts, and only once per load.
      const starting = currentTrack(this.state);
      if (starting && starting.id === trackId) {
        void import('../stores/library').then(({ useLibrary }) => {
          useLibrary.getState().recordPlay(starting);
        });
      }
      this.ticket = ticket;
      const audio = this.el;
      audio.src = absoluteStreamUrl(ticket.stream_url);
      audio.load();
      if (options.startAt && options.startAt > 0) {
        const restore = () => {
          audio.currentTime = options.startAt ?? 0;
          audio.removeEventListener('loadedmetadata', restore);
        };
        audio.addEventListener('loadedmetadata', restore);
      }
      this.updateMediaMetadata();
      if (options.autoplay) {
        try {
          await audio.play();
        } catch {
          // Autoplay policy: leave it paused and let the user press play.
          this.state._setPlaying(false);
          this.state._setBuffering(false);
        }
      }
      this.scheduleRefresh();
      this.preloadNext();
    } catch (error) {
      this.handleLoadError(error, trackId);
    } finally {
      this.resolvingFor = null;
    }
  }

  private handleLoadError(error: unknown, trackId: string): void {
    this.state._setBuffering(false);
    if (error instanceof ApiError) {
      if (error.code === 'drm_protected' || error.code === 'track_unavailable') {
        this.state._setError('This track cannot be played here. Skipping…');
        window.setTimeout(() => this.state.next({ auto: true }), 1800);
        return;
      }
      if (error.code === 'rate_limited') {
        this.state._setError('Too many requests. Pausing for a moment.');
        window.setTimeout(() => void this.load(trackId, { autoplay: true }), (error.retryAfter ?? 10) * 1000);
        return;
      }
      if (error.code === 'overloaded') {
        this.state._setError('The server is busy. Retrying…');
        window.setTimeout(() => void this.load(trackId, { autoplay: true }), 3000);
        return;
      }
    }
    this.state._setError('Could not start this track. Skipping to the next.');
    window.setTimeout(() => this.state.next({ auto: true }), 2200);
  }

  private handleMediaError(): void {
    const audio = this.el;
    if (!audio || !audio.error) return;
    // A dead signed URL looks like NETWORK/ABORTED; refresh once, keep position.
    if (this.ticket && this.ticket.expires_at * 1000 < Date.now() + 1000 && !this.refreshing) {
      this.refreshing = true;
      const resumeAt = audio.currentTime;
      const wasPlaying = this.state.isPlaying;
      void this.load(this.activeTrackId ?? '', { autoplay: wasPlaying, startAt: resumeAt }).finally(() => {
        this.refreshing = false;
      });
      return;
    }
    this.state._setBuffering(false);
    this.state._setError('Playback failed. Moving to the next track.');
    window.setTimeout(() => this.state.next({ auto: true }), 1500);
  }

  private scheduleRefresh(): void {
    if (!this.ticket) return;
    const delay = Math.max(30_000, this.ticket.expires_at * 1000 - Date.now() - RESOLVE_REFRESH_MARGIN);
    window.setTimeout(() => {
      if (!this.ticket || this.activeTrackId !== this.ticket.track_id) return;
      void api
        .resolve(this.ticket.track_id)
        .then((ticket) => {
          this.ticket = ticket;
          this.scheduleRefresh();
        })
        .catch(() => undefined);
    }, delay);
  }

  /** Warm the next track on both sides: server transcode + browser buffer. */
  private preloadNext(): void {
    const state = this.state;
    const { queue, index } = state;
    if (queue.length === 0) return;
    const upcoming = queue[index + 1] ?? (state.repeat === 'all' ? queue[0] : null);
    if (!upcoming || upcoming.id === this.activeTrackId) return;
    if (this.preloaded?.id === upcoming.id) return;

    if (this.preloaded) {
      this.preloaded.el.src = '';
      this.preloaded = null as unknown as HTMLAudioElement;
    }

    void api.prefetch(upcoming.id);
    void api
      .resolve(upcoming.id)
      .then((ticket) => {
        const ghost = new Audio();
        ghost.preload = 'auto';
        ghost.src = absoluteStreamUrl(ticket.stream_url);
        this.preloaded = { id: upcoming.id, el: ghost };
      })
      .catch(() => undefined);
  }

  /* ---------------------------------------------------------------- media session */

  private installMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* some actions are unsupported in some browsers */
      }
    };
    set('play', () => this.state.play());
    set('pause', () => this.state.pause());
    set('previoustrack', () => this.state.previous());
    set('nexttrack', () => this.state.next());
    set('seekbackward', (details) => this.seekBy(-(details.seekOffset ?? 10)));
    set('seekforward', (details) => this.seekBy(details.seekOffset ?? 10));
    set('seekto', (details) => {
      if (typeof details.seekTime === 'number') this.state.seek(details.seekTime);
    });
  }

  private seekBy(offset: number): void {
    const audio = this.el;
    if (!audio) return;
    this.state.seek(Math.max(0, Math.min(audio.duration || Infinity, audio.currentTime + offset)));
  }

  private updateMediaMetadata(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const track = currentTrack(this.state);
    if (!track) return;
    const art = track.artwork.large ?? track.artwork.crop ?? undefined;
    const sizes = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'];
    const artwork = art ? sizes.map((size) => ({ src: art, sizes: size, type: 'image/jpeg' })) : [];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist.username,
        album: track.album ?? track.genre ?? 'Auralis',
        artwork,
      });
    } catch {
      /* MediaMetadata unsupported */
    }
    this.updatePositionState();
  }

  private updatePositionState(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const audio = this.el;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate,
        position: Math.min(audio.currentTime, audio.duration),
      });
    } catch {
      /* setPositionState is picky; never fatal */
    }
  }

  /* ---------------------------------------------------------------- helpers */

  /** 0..1 buffered fraction at the playhead, for the progress bar's second layer. */
  bufferedFraction(): number {
    const audio = this.el;
    if (!audio || audio.buffered.length === 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) return 0;
    const end = audio.buffered.end(audio.buffered.length - 1);
    return Math.min(1, end / audio.duration);
  }

  /** Average of the left/right analyser bins, used by the level bars. */
  element(): HTMLAudioElement | null {
    return this.el;
  }

  /** Called by the visualiser when the artwork-level widgets mount. */
  async resumeContext(): Promise<void> {
    const audio = this.el;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => undefined);
  }
}

export const engine: AudioEngine =
  typeof window !== 'undefined' && window.__auralis_engine__
    ? window.__auralis_engine__
    : new AudioEngine();

if (typeof window !== 'undefined') {
  window.__auralis_engine__ = engine;
}
