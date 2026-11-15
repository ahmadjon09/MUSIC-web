/**
 * How long a listener actually listened.
 *
 * The account stores plays with their real listening time, which is what lets the
 * recommendations tell a song that was loved from one that was skipped after four
 * seconds. Counting wall-clock time between "play" and "stop" would count paused
 * minutes, stalls and seeks, so this follows the playhead instead: each progress
 * event adds the distance moved since the last one, but only when that distance is
 * what normal playback looks like. A jump (a seek) or no movement (buffering, paused)
 * adds nothing.
 *
 * A play has a stable id. Progress is reported every so often under that same id,
 * and the server replaces the earlier report instead of counting a second play, so
 * a tab that dies mid-song still leaves an accurate record and nothing is counted twice.
 */
import type { AccountEvent } from '../lib/types';

export type PlayReport = Extract<AccountEvent, { type: 'play' }>;

export interface MeterOptions {
  now?: () => number;
  /** Makes the unique part of a play id. */
  nonce?: () => string;
  /** Shortest listen worth recording unless the track finished. */
  minMs?: number;
  /** Listened time between progress reports. */
  progressMs?: number;
  /** Share of the track that counts as "finished" even if the end never played (a skip in the outro). */
  completeRatio?: number;
}

/** The most the playhead can move between two events and still be normal playback (rate up to 2×). */
export const MAX_STEP_S = 2.5;

export class ListeningMeter {
  private current: { id: string; trackId: string; durationMs: number; context: string; startedAt: number } | null = null;
  private position = 0;
  private listened = 0; // seconds
  private reported = 0; // seconds already reported
  private sequence = 0;
  private readonly run: string;
  private readonly now: () => number;
  private readonly minMs: number;
  private readonly progressS: number;
  private readonly completeRatio: number;

  constructor(
    private readonly emit: (report: PlayReport) => void,
    options: MeterOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.run = (options.nonce ?? (() => Math.random().toString(36).slice(2, 8)))();
    this.minMs = options.minMs ?? 3000;
    this.progressS = (options.progressMs ?? 30_000) / 1000;
    this.completeRatio = options.completeRatio ?? 0.85;
  }

  get open(): boolean {
    return this.current !== null;
  }

  /** Listened time so far on the open play, in ms. */
  get listenedMs(): number {
    return Math.round(this.listened * 1000);
  }

  /**
   * A track started playing. Beginning the track that is already open (the source was
   * refreshed, or playback resumed) changes nothing; beginning another one closes the
   * previous play as skipped first.
   */
  begin(track: { id: string; duration_ms: number }, context: string): void {
    if (this.current?.trackId === track.id) return;
    this.finish('skipped');
    this.sequence += 1;
    this.current = {
      id: `${this.run}-${this.sequence}`,
      trackId: track.id,
      durationMs: track.duration_ms,
      context,
      startedAt: this.now(),
    };
    this.position = 0;
    this.listened = 0;
    this.reported = 0;
  }

  /** The element knows the real duration once metadata loads; trust it over the catalogue's. */
  setDuration(seconds: number): void {
    if (this.current && Number.isFinite(seconds) && seconds > 0) this.current.durationMs = Math.round(seconds * 1000);
  }

  /** Playhead moved (a `timeupdate`). */
  tick(position: number): void {
    if (!this.current) return;
    const step = position - this.position;
    this.position = position;
    if (step > 0 && step < MAX_STEP_S) this.listened += step;
    if (this.listened - this.reported >= this.progressS) this.report(false);
  }

  /** The listener jumped: do not count the distance. */
  seeked(position: number): void {
    this.position = position;
  }

  /**
   * The play is over. `ended` means it ran to the end. Anything shorter than the
   * minimum that was not completed is not recorded: an accidental tap is not a play.
   */
  finish(reason: 'ended' | 'skipped'): void {
    const play = this.current;
    if (!play) return;
    const completed = reason === 'ended' || (play.durationMs > 0 && this.listened * 1000 >= this.completeRatio * play.durationMs);
    if (completed || this.listened * 1000 >= this.minMs) this.report(completed);
    this.current = null;
  }

  /** Report progress without closing the play (the page is being hidden or closed). */
  snapshot(): void {
    if (this.current && this.listened * 1000 >= this.minMs) this.report(false);
  }

  private report(completed: boolean): void {
    const play = this.current;
    if (!play) return;
    this.reported = this.listened;
    this.emit({
      type: 'play',
      client_id: play.id,
      track_id: play.trackId,
      duration_ms: Math.max(0, Math.round(play.durationMs)),
      listened_ms: Math.round(this.listened * 1000),
      completed,
      context: play.context,
      at: play.startedAt,
    });
  }
}

/** A short, safe label for where a play came from, derived from the queue's origin address. */
export function contextCode(href: string | undefined): string {
  const path = (href ?? '').split(/[?#]/)[0] ?? '';
  if (path.startsWith('/charts')) return 'charts';
  if (path.startsWith('/search')) return 'search';
  if (path.startsWith('/library')) return 'library';
  if (path.startsWith('/playlist')) return 'playlist';
  if (path.startsWith('/track')) return 'related';
  if (path.startsWith('/artist')) return 'artist';
  if (path.startsWith('/genre')) return 'genre';
  if (path === '/' || path === '') return 'home';
  return 'player';
}
