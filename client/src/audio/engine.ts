import { t } from '../lib/i18n';
/**
 * Audio engine.
 *
 * One persistent <audio> element for the whole application. The app is a single page
 * that never reloads between screens, so playback survives every navigation, modal
 * and sheet by construction: nothing a screen does can reach this element.
 *
 * Responsibilities:
 *  - resolve a signed stream URL for the current track, and refresh it when it expires
 *    mid-playback, resuming at the same position;
 *  - start every new track at zero. A track change is a hard reset: the old element
 *    state, the old restore handler and the old playhead all go;
 *  - keep the store in sync with media events;
 *  - preload the next track and prefetch its resolve on the server;
 *  - keep the queue from running dry (continuous playback);
 *  - tell the operating system what is playing (lock screen, notification);
 *  - measure real listening time for the account.
 *
 * Every guard against the "new track inherits the old track's position" bug from the
 * previous engine is kept: see `switching` and `awaitingFresh`, and
 * tests/audio-engine.test.ts, which is where that bug is pinned down.
 */

import { absoluteStreamUrl, api, ApiError, preferredQuality } from '../lib/api';
import { installOutboxLifecycle, outbox } from '../lib/outbox';
import { useLibrary } from '../stores/library';
import { currentTrack, nextIndex, tracksAhead, usePlayer, type PlayerStore } from '../stores/player';
import type { StreamTicket } from '../lib/types';
import { reportNetwork } from '../lib/network';
import { MediaSessionBridge } from './mediaSession';
import { contextCode, ListeningMeter } from './meter';

type Listener = () => void;

/** Refresh a signed URL this long before it expires. */
const RESOLVE_REFRESH_MARGIN = 45_000;
/** How long after a low-rung ticket to look once more for the high copy. */
const HIGH_QUALITY_RETRY_MS = 20_000;
/** Start looking for more music when this few tracks are left. */
const LOW_WATER = 3;
/** After a fruitless search for more, wait before trying again. */
const EXTEND_COOLDOWN_MS = 60_000;
const EXTEND_FAILURE_COOLDOWN_MS = 30_000;
const EXTEND_BATCH = 24;
const EXCLUDE_LIMIT = 120;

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
  /** When the current load last resolved, to decide if the high rung is worth retrying. */
  private resolvedAt = 0;
  private nextTicket: StreamTicket | null = null;
  private resolvingFor: string | null = null;
  private preloadedTrackId: string | null = null;
  private preloadingTicketFor: string | null = null;
  private unsubscribe: (() => void) | null = null;
  private refreshing = false;
  private isMounted = false;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private highQualityTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped on every load attempt; stale async continuations compare and bail. */
  private loadToken = 0;
  /** Retry count per track to avoid instant skip loops on transient failures. */
  private loadRetries = new Map<string, number>();
  /** The pending `loadedmetadata` restore, kept so it can be detached. */
  private restore: (() => void) | null = null;
  /** True while a new source is being attached: media events are not state. */
  private switching = false;
  /** True between attaching a source and that source reporting metadata. */
  private awaitingFresh = false;
  /** Set when a track starts loading; a `waiting` before `playing` is a real stall. */
  private pendingStall = false;

  /**
   * The last playhead the engine itself wrote into the store. A store time that differs
   * from it was written by someone else (the progress bar, Previous, a lock-screen seek)
   * and is a request to move the element; one that matches is only a stale echo and must
   * never drag the element back.
   */
  private lastWritten = 0;

  private readonly meter = new ListeningMeter((report) => outbox.push(report));
  private readonly session = new MediaSessionBridge();
  private lastPositionPush = 0;

  /** Continuous playback: where the next batch of similar tracks comes from. */
  private extending: Promise<void> | null = null;
  private extendCooldownUntil = 0;
  private cursors = new Map<string, string | null>();
  private removeLifecycle: (() => void) | null = null;

  /** Must be called once, from the app's root effect. Safe to call again. */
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
      if (typeof window !== 'undefined') window.__auralis_audio__ = audio;
    }
    this.el = audio;
    this.isMounted = true;

    // Attach media listeners only once per audio element.
    const tagged = audio as unknown as { _auralisBound?: boolean };
    if (tagged._auralisBound === undefined) {
      tagged._auralisBound = true;

      // `currentSrc` is empty from the moment the old source is detached until the new
      // one is attached, which is a reliable "this event is not about a track the
      // listener can see" signal.
      audio.addEventListener('play', () => {
        if (audio.currentSrc && !this.switching) {
          this.state._setPlaying(true);
          this.session.setPlaying(true);
        }
      });
      audio.addEventListener('pause', () => {
        if (audio.ended || !audio.currentSrc) return;
        if (!this.switching) {
          this.state._setPlaying(false);
          this.session.setPlaying(false);
        }
      });
      audio.addEventListener('waiting', () => {
        this.state._setBuffering(true);
        // Bytes are not arriving fast enough to keep playing. Covers step down with it,
        // so the next screen does not make the stall worse.
        if (this.pendingStall) {
          this.pendingStall = false;
          reportNetwork({ stalled: true });
        }
      });
      audio.addEventListener('playing', () => {
        this.awaitingFresh = false;
        this.switching = false;
        this.pendingStall = false;
        this.state._setBuffering(false);
        // Do NOT clear the retry count here. A source that dies a few seconds in
        // (a JSON 503 body from a cold origin, handed to `<audio>` as audio)
        // reports `playing`, then `error`, over and over; clearing the count turned
        // that into an endless retry instead of the skip the listener expects.
        if (this.state.error) this.state._setError(null);
        // `play` fires while the new source is still being attached and is ignored above;
        // by now sound is really coming out, so tell the lock screen.
        this.session.setPlaying(true);
      });
      audio.addEventListener('loadedmetadata', () => {
        this.awaitingFresh = false;
        this.switching = false;
        this.meter.setDuration(audio.duration);
      });
      audio.addEventListener('canplay', () => {
        this.awaitingFresh = false;
        this.switching = false;
        this.state._setBuffering(false);
      });
      // Until the new source reports metadata, every time/duration event still
      // describes the outgoing track. Reporting one is how a fresh track used to
      // inherit the old one's progress bar and, through the seek branch below, its
      // playhead.
      audio.addEventListener('timeupdate', () => {
        if (this.switching || this.awaitingFresh) return;
        this.writeTime(audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : 0);
        this.meter.tick(audio.currentTime);
        this.pushPosition(audio);
        if (Number.isFinite(audio.duration) && audio.duration > 0 && audio.duration - audio.currentTime <= 35) {
          this.preloadNext();
        }
      });
      audio.addEventListener('seeked', () => {
        if (!this.switching && !this.awaitingFresh) this.meter.seeked(audio.currentTime);
      });
      audio.addEventListener('durationchange', () => {
        if (this.switching || this.awaitingFresh) return;
        this.writeTime(audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : 0);
        this.meter.setDuration(audio.duration);
      });
      audio.addEventListener('ended', () => void this.handleEnded());
      audio.addEventListener('error', () => {
        this.awaitingFresh = false;
        this.switching = false;
        this.handleMediaError();
      });
    }

    usePlayer.getState()._hydrate();
    this.applyVolume();
    this.applyRate();
    this.installSession();
    this.subscribeToStore();
    this.syncToStore();

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.removeLifecycle?.();
      this.removeLifecycle = installOutboxLifecycle(() => this.meter.snapshot());
      window.removeEventListener('online', this.onOnline); // never stack listeners if mounted twice
      window.addEventListener('online', this.onOnline);
    }
  }

  unmount(): void {
    // In a single-page app unmount must NEVER pause playback: only external subscribers go.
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

  /** Publish the element's position and remember that it was the engine that did. */
  private writeTime(position: number, duration: number): void {
    this.lastWritten = position;
    this.state._setTime(position, duration);
  }

  /** React to store intents. Compares against the last rendered state. */
  private subscribeToStore(): void {
    this.unsubscribe?.();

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
      let trackChanged = false;

      if (trackId !== lastTrackId || state.index !== lastIndex || state.queue.length !== lastQueueLength) {
        trackChanged = true;
        const changedTrack = trackId !== lastTrackId;
        lastTrackId = trackId;
        lastIndex = state.index;
        lastQueueLength = state.queue.length;
        this.notify();
        if (changedTrack) this.meter.finish('skipped'); // the previous play ends here
        if (changedTrack || !track) {
          if (track) void this.load(track.id, { autoplay: state.isPlaying, startAt: 0 });
          else {
            this.el?.pause();
            this.session.setTrack(null);
          }
        }
        // The queue changed (a track removed or added): the "running low" question may have a new answer.
        void this.ensureUpcoming();
      }

      if (state.isPlaying !== lastIsPlaying) {
        lastIsPlaying = state.isPlaying;
        this.session.setPlaying(state.isPlaying); // the lock screen follows what the listener asked for, at once
        if (state.isPlaying) {
          if (!trackChanged) void this.el?.play().catch(() => this.state._setBuffering(false));
        } else {
          this.el?.pause();
        }
        this.updatePositionState();
      }

      // Never treat the outgoing track's playhead as a seek request for the incoming
      // one. That comparison is only meaningful inside one track.
      if (
        !trackChanged &&
        !this.switching &&
        !this.awaitingFresh &&
        state.currentTime !== this.lastWritten && // written by the UI, not an echo of the engine's own last update
        Math.abs(state.currentTime - (this.el?.currentTime ?? 0)) > 0.5 &&
        state.isPlaying === lastIsPlaying
      ) {
        // External seek request (progress bar, lyrics line, keyboard).
        if (this.el && state.currentTime !== lastSeekTarget) {
          lastSeekTarget = state.currentTime;
          this.lastWritten = state.currentTime;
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

    // If audio is already playing the current track, leave it running seamlessly.
    if (this.el && !this.el.paused && this.activeTrackId === track?.id) {
      this.notify();
      // Ensure rate is applied in case it changed while paused or on hydration
      this.applyRate();
      return;
    }

    if (track && (!this.activeTrackId || this.activeTrackId !== track.id)) {
      // After a launch the store holds the position saved with this very track, so carry
      // on from there. (A track *change* never gets here: that path always starts at zero,
      // which is what the "new track inherits the old playhead" guards are for.)
      const resumeAt = state.currentTime;
      // A restored queue comes back paused (isPlaying is not persisted), so this never
      // starts sound nobody asked for; after a hot reload it resumes what was playing.
      void this.load(track.id, { autoplay: state.isPlaying, startAt: resumeAt });
    }
    // Ensure rate is applied on initial sync
    this.applyRate();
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
   * Load a track: resolve a fresh signed URL, point the element at it, and restore
   * position. Safe to call repeatedly for the same id.
   */
  async load(trackId: string, options: { autoplay: boolean; startAt?: number }): Promise<void> {
    const audio = this.el;
    if (!audio) return;
    if (this.activeTrackId === trackId && this.ticket && this.ticket.expires_at * 1000 > Date.now()) {
      if (options.autoplay && audio.paused) void audio.play().catch(() => undefined);
      return;
    }
    if (this.resolvingFor === trackId) return;

    const token = ++this.loadToken;
    this.resolvingFor = trackId;
    this.state._setBuffering(true);
    this.state._setError(null);

    try {
      const preResolved =
        this.nextTicket &&
        this.nextTicket.track_id === trackId &&
        this.nextTicket.expires_at * 1000 > Date.now() + 15_000
          ? this.nextTicket
          : null;
      if (preResolved) this.nextTicket = null;
      const ticket = preResolved ?? (await api.resolve(trackId, preferredQuality()));
      // A newer load started while this one was in flight: drop it silently.
      if (token !== this.loadToken) return;
      if (currentTrack(this.state)?.id !== trackId) return; // the listener moved on
      this.activeTrackId = trackId;

      // History is written here, not on every play() call: a resume or a seek must not
      // reorder "recently played". Only a track that actually starts streaming counts,
      // and only once per load.
      const starting = currentTrack(this.state);
      if (starting && starting.id === trackId) {
        useLibrary.getState().recordPlay(starting);
        this.meter.begin(starting, contextCode(this.state.originHref));
      }
      this.ticket = ticket;
      this.resolvedAt = Date.now();
      this.attachSource(audio, absoluteStreamUrl(ticket.stream_url), { token, trackId, startAt: options.startAt ?? 0 });
      void this.session.setTrack(starting ?? null);
      // The high copy is being encoded because this load asked for it. When the encode
      // finishes the resolve above will hand it over, but only after a refresh — so a
      // short re-check swaps it in on this track instead of the next one.
      if (!ticket.quality_ready && preferredQuality() === 'high') this.retryHighQuality(token, trackId);
      if (options.autoplay) {
        try {
          await audio.play();
        } catch {
          // Autoplay policy: leave it paused and let the listener press play.
          this.switching = false;
          this.state._setPlaying(false);
          this.state._setBuffering(false);
        }
      }
      this.scheduleRefresh();
      this.preloadNext();
      void this.ensureUpcoming();
    } catch (error) {
      if (token === this.loadToken) this.handleLoadError(error, trackId);
    } finally {
      if (this.resolvingFor === trackId) this.resolvingFor = null;
    }
  }

  /**
   * Point the element at a new source, from zero.
   *
   * Clearing `src` first is deliberate. Assigning a new `src` alone leaves the
   * element's previous playhead and pending `loadedmetadata` handlers alive in some
   * browsers, so a restore queued for the last track fires on this one and seeks it to
   * the old position. Everything here is guarded by the load token so a superseded
   * load cannot touch the element at all.
   */
  private attachSource(audio: HTMLAudioElement, url: string, options: { token: number; trackId: string; startAt: number }): void {
    this.switching = true;
    this.awaitingFresh = true;
    this.pendingStall = true;
    this.detachRestore();

    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    audio.src = url;
    audio.load();
    this.writeTime(0, 0);

    if (options.startAt > 0) {
      const { token, trackId, startAt } = options;
      const restore = () => {
        this.detachRestore();
        if (token !== this.loadToken || this.activeTrackId !== trackId) return;
        try {
          audio.currentTime = startAt;
          this.writeTime(startAt, Number.isFinite(audio.duration) ? audio.duration : 0);
        } catch {
          /* seeking before metadata settles is not fatal */
        }
      };
      this.restore = restore;
      audio.addEventListener('loadedmetadata', restore, { once: true });
    }

    // Safety net: a source that never reports metadata (dead network, expired ticket)
    // must not leave the engine deaf to media events forever.
    window.setTimeout(() => {
      if (options.token !== this.loadToken) return;
      this.switching = false;
      this.awaitingFresh = false;
    }, 8000);
  }

  private detachRestore(): void {
    if (this.restore && this.el) this.el.removeEventListener('loadedmetadata', this.restore);
    this.restore = null;
  }

  /* ---------------------------------------------------------------- the end of a track */

  private async handleEnded(): Promise<void> {
    this.meter.finish('ended');
    const audio = this.el;
    const state = this.state;

    // `repeat one` loops the element itself: asking the store for "the next track"
    // answers with the same index, which changes nothing and would leave a paused element.
    if (state.repeat === 'one' && audio) {
      audio.currentTime = 0;
      const track = currentTrack(state);
      if (track) this.meter.begin(track, contextCode(state.originHref));
      void audio.play().catch(() => this.state._setPlaying(false));
      return;
    }

    // Out of tracks with autoplay on: find more before deciding the music is over.
    if (nextIndex(state, true) === -1 && state.autoplay && state.repeat === 'off') {
      await this.ensureUpcoming(true);
    } else {
      void this.ensureUpcoming();
    }
    this.state.next({ auto: true });
  }

  /* ---------------------------------------------------------------- continuous playback */

  /**
   * Keep the queue from running dry. When few tracks are left, ask for more like the
   * one now playing: first the next page of its related list (a deep pool, paged by
   * cursor), then picks seeded from it. It drifts the way a radio does, and stays out
   * of the way when the listener turned autoplay or repeat on.
   */
  ensureUpcoming(force = false): Promise<void> {
    if (this.extending) return this.extending;
    const state = this.state;
    if (!state.autoplay || state.repeat !== 'off' || state.queue.length === 0) return Promise.resolve();
    if (!force && tracksAhead(state) > LOW_WATER) return Promise.resolve();
    if (Date.now() < this.extendCooldownUntil) return Promise.resolve();
    const seed = currentTrack(state);
    if (!seed) return Promise.resolve();

    this.extending = (async () => {
      this.state._setExtending(true);
      try {
        let added = 0;
        if (this.cursors.get(seed.id) !== null) {
          // Keep paging the same seed while pages are all things already queued.
          for (let attempt = 0; attempt < 3 && added < LOW_WATER; attempt += 1) {
            const cursor = this.cursors.get(seed.id) ?? undefined;
            const page = await api.related(seed.id, EXTEND_BATCH, cursor);
            if (this.cursors.size > 40) this.cursors.clear(); // a long session must not grow this forever
            this.cursors.set(seed.id, page.next_cursor);
            // The listener may have switched autoplay off while this was on its way.
            if (!usePlayer.getState().autoplay) return;
            added += usePlayer.getState().extendQueue(page.items);
            if (!page.next_cursor) break;
          }
        }
        if (added === 0) {
          const exclude = usePlayer.getState().queue.slice(-EXCLUDE_LIMIT).map((track) => track.id);
          const picks = await api.recommendations({ seeds: [seed.id], exclude, limit: EXTEND_BATCH });
          if (!usePlayer.getState().autoplay) return;
          added = usePlayer.getState().extendQueue(picks.items);
        }
        if (added > 0) this.preloadNext();
        else this.extendCooldownUntil = Date.now() + EXTEND_COOLDOWN_MS;
      } catch {
        this.extendCooldownUntil = Date.now() + EXTEND_FAILURE_COOLDOWN_MS;
      } finally {
        this.state._setExtending(false);
        this.extending = null;
      }
    })();
    return this.extending;
  }

  /* ---------------------------------------------------------------- errors */

  private handleLoadError(error: unknown, trackId: string): void {
    this.state._setBuffering(false);
    if (error instanceof ApiError) {
      console.warn(`[KYUM] Stream resolve failed for ${trackId} (${error.status} ${error.code}): ${error.message}`);
      if (error.code === 'drm_protected' || error.code === 'track_unavailable' || error.status === 404) {
        this.state._setError(t("This track isn't available. Skipping…"));
        window.setTimeout(() => this.state.next({ auto: true }), 1800);
        return;
      }
      if (error.code === 'rate_limited') {
        this.state._setError(t("Too many requests. Pausing for a moment."));
        window.setTimeout(() => void this.load(trackId, { autoplay: true }), (error.retryAfter ?? 10) * 1000);
        return;
      }
      if (error.code === 'overloaded') {
        this.state._setError(t("The server is busy. Retrying…"));
        window.setTimeout(() => void this.load(trackId, { autoplay: true }), 3000);
        return;
      }
      if (error.code === 'network_error' || error.status === 0) {
        // Offline is not a reason to burn through the queue: wait here and resume on reconnect.
        this.state._setError(t("No connection. Playback will resume when you're back online."));
        this.state._setPlaying(false);
        return;
      }
    } else {
      console.warn(`[KYUM] Stream load failed for ${trackId}:`, error);
    }
    const retries = (this.loadRetries.get(trackId) ?? 0) + 1;
    this.loadRetries.set(trackId, retries);
    if (retries <= 1) {
      this.state._setError(t("Couldn't start this track. Retrying…"));
      window.setTimeout(() => void this.load(trackId, { autoplay: true }), 1200);
      return;
    }
    this.state._setError(t("Couldn't start this track. Skipping to the next."));
    window.setTimeout(() => this.state.next({ auto: true }), 3500);
  }

  private onOnline = (): void => {
    const track = currentTrack(this.state);
    if (this.state.error && track && this.el && (this.el.paused || !this.activeTrackId)) {
      this.activeTrackId = null;
      void this.load(track.id, { autoplay: true, startAt: this.el.currentTime });
    }
  };

  private handleMediaError(): void {
    const audio = this.el;
    if (!audio || !audio.error) return;
    // A dead or invalid signed URL (e.g., server restart / expired ticket) looks like
    // NETWORK or SRC_NOT_SUPPORTED; clear the cached ticket so retry resolves a fresh one.
    const expired = Boolean(this.ticket && this.ticket.expires_at * 1000 < Date.now() + 1000);
    if (expired && !this.refreshing) {
      this.refreshing = true;
      this.ticket = null;
      const resumeAt = audio.currentTime;
      const wasPlaying = this.state.isPlaying;
      void this.load(this.activeTrackId ?? '', { autoplay: wasPlaying, startAt: resumeAt }).finally(() => {
        this.refreshing = false;
      });
      return;
    }
    const failedId = this.activeTrackId ?? '';
    console.warn(`[KYUM] Audio playback failed for ${failedId || 'unknown'} (media error code ${audio.error.code}).`);
    this.state._setBuffering(false);
    const retries = (this.loadRetries.get(failedId) ?? 0) + 1;
    this.loadRetries.set(failedId, retries);
    if (failedId && retries <= 1) {
      this.ticket = null;
      this.state._setError(t("Playback failed. Retrying…"));
      window.setTimeout(() => void this.load(failedId, { autoplay: true, startAt: audio.currentTime || 0 }), 1200);
      return;
    }
    this.state._setError(t("Playback failed. Moving to the next track."));
    window.setTimeout(() => this.state.next({ auto: true }), 3500);
  }

  /**
   * Look once more for the high copy, a while after a resolve said it was still being
   * made. One retry, not a poll: if it is not ready now, the ticket refresh near expiry
   * picks it up, and a track that ends first simply gets it next time.
   *
   * The switch is done by the existing ticket refresh path rather than by swapping `src`
   * here — a source swap mid-song costs a buffer, and the listener is already hearing
   * the low copy without a gap.
   */
  private retryHighQuality(token: number, trackId: string): void {
    clearTimeout(this.highQualityTimer);
    this.highQualityTimer = setTimeout(() => {
      if (token !== this.loadToken || this.activeTrackId !== trackId) return;
      if (Date.now() - this.resolvedAt < 8_000) return;
      void api
        .resolve(trackId, 'high')
        .then((ticket) => {
          if (token !== this.loadToken || this.activeTrackId !== trackId) return;
          if (ticket.quality === 'high' && this.ticket?.quality !== 'high') this.adoptQuality(ticket);
        })
        .catch(() => undefined);
    }, HIGH_QUALITY_RETRY_MS);
  }

  /**
   * Take a better rung without interrupting the song: the element is pointed at the new
   * URL at the current playhead. Only called when the bytes are already on the server, so
   * the seek is short.
   */
  private adoptQuality(ticket: StreamTicket): void {
    const audio = this.el;
    if (!audio || this.activeTrackId !== ticket.track_id) return;
    this.ticket = ticket;
    this.scheduleRefresh();
    if (audio.paused) return; // it will be used on the next play, no reason to interrupt silence
    const at = audio.currentTime || 0;
    this.attachSource(audio, absoluteStreamUrl(ticket.stream_url), { token: this.loadToken, trackId: ticket.track_id, startAt: Math.max(0, at - 0.25) });
    void audio.play().catch(() => undefined);
  }

  private scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    if (!this.ticket) return;
    const delay = Math.max(30_000, this.ticket.expires_at * 1000 - Date.now() - RESOLVE_REFRESH_MARGIN);
    this.refreshTimer = setTimeout(() => {
      if (!this.ticket || this.activeTrackId !== this.ticket.track_id) return;
      void api
        .resolve(this.ticket.track_id, preferredQuality())
        .then((ticket) => {
          this.ticket = ticket;
          this.scheduleRefresh();
        })
        .catch(() => undefined);
    }, delay);
  }

  /** Warm the next track in the server audio cache and pre-resolve its stream ticket. */
  private preloadNext(): void {
    const state = this.state;
    const { queue, index } = state;
    if (queue.length === 0) return;
    const upcoming = queue[index + 1] ?? (state.repeat === 'all' ? queue[0] : null);
    if (!upcoming || upcoming.id === this.activeTrackId) return;
    if (this.preloadedTrackId !== upcoming.id) {
      this.preloadedTrackId = upcoming.id;
      void api.prefetch(upcoming.id);
    }
    const ticketFresh =
      this.nextTicket &&
      this.nextTicket.track_id === upcoming.id &&
      this.nextTicket.expires_at * 1000 > Date.now() + 30_000;
    if (!ticketFresh && this.preloadingTicketFor !== upcoming.id) {
      this.preloadingTicketFor = upcoming.id;
      void api
        .resolve(upcoming.id, preferredQuality())
        .then((ticket) => {
          this.nextTicket = ticket;
        })
        .catch(() => undefined)
        .finally(() => {
          if (this.preloadingTicketFor === upcoming.id) this.preloadingTicketFor = null;
        });
    }
  }

  /* ---------------------------------------------------------------- operating system */

  private installSession(): void {
    this.session.install({
      play: () => this.state.play(),
      pause: () => this.state.pause(),
      previous: () => this.state.previous(),
      next: () => this.state.next(),
      stop: () => {
        this.state.pause();
        this.state.seek(0);
      },
      seekTo: (seconds) => this.state.seek(seconds),
      seekBy: (offset) => this.seekBy(offset),
    });
  }

  private seekBy(offset: number): void {
    const audio = this.el;
    if (!audio) return;
    this.state.seek(Math.max(0, Math.min(audio.duration || Infinity, audio.currentTime + offset)));
  }

  /** The OS needs the position now and then, not 4 times a second. */
  private pushPosition(audio: HTMLAudioElement): void {
    const now = Date.now();
    if (now - this.lastPositionPush < 1000) return;
    this.lastPositionPush = now;
    this.session.setPosition(audio.currentTime, audio.duration, audio.playbackRate);
  }

  private updatePositionState(): void {
    const audio = this.el;
    if (audio) this.session.setPosition(audio.currentTime, audio.duration, audio.playbackRate);
  }

  /* ---------------------------------------------------------------- helpers */

  /** 0..1 buffered fraction at the playhead, for the progress bar's second layer. */
  bufferedFraction(): number {
    const audio = this.el;
    if (!audio || audio.buffered.length === 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) return 0;
    const end = audio.buffered.end(audio.buffered.length - 1);
    return Math.min(1, end / audio.duration);
  }

  element(): HTMLAudioElement | null {
    return this.el;
  }
}

export const engine: AudioEngine =
  typeof window !== 'undefined' && window.__auralis_engine__ ? window.__auralis_engine__ : new AudioEngine();

if (typeof window !== 'undefined') {
  window.__auralis_engine__ = engine;
}
