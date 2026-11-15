/**
 * The outbox for what a signed-in listener does: plays (with how long they
 * actually listened), likes, searches.
 *
 * Reporting must never get in the way of listening, so this is a queue and not a
 * set of fire-and-forget calls:
 *
 *  - events are batched (the server takes 100 per request) and sent a few seconds
 *    after the first one, so a burst of skips is one request;
 *  - they are kept in localStorage until the server has them, so closing the tab
 *    mid-song loses nothing and the next visit delivers them;
 *  - a play carries a stable `client_id`. Re-sending it (a progress update, or a
 *    retry after a timeout) replaces the earlier report instead of counting twice;
 *  - a failed send backs off (8 s, 16 s … 5 min) and never throws at the caller;
 *  - the queue belongs to one account. Signing out empties it, and a queue left by
 *    someone else is dropped on load rather than delivered to the wrong person;
 *  - nothing is queued while signed out: an anonymous visitor's activity stays in
 *    their own browser.
 */

import type { AccountEvent } from './types';

const STORAGE_KEY = 'auralis.events.v1';
/** Hard ceiling, so a server that is down for a week cannot fill the disk. */
export const MAX_QUEUED = 500;
/** What the server accepts in one call. */
export const BATCH_SIZE = 100;
export const FLUSH_DELAY_MS = 8_000;
export const MAX_BACKOFF_MS = 5 * 60_000;

export interface SendResult {
  skipped?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface QueueDeps {
  /** Deliver one batch. Rejects on failure; the error may carry `status` and `retryAfter`. */
  send: (events: AccountEvent[], options: { keepalive: boolean }) => Promise<SendResult | unknown>;
  /** The signed-in account's id, or null. */
  accountId: () => string | null;
  storage?: StorageLike | null;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Stored {
  uid: string;
  events: AccountEvent[];
}

/** HTTP statuses that mean "this batch will never be accepted", as opposed to "try later". */
function isPermanentRejection(status: number | undefined): boolean {
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export class EventQueue {
  private events: AccountEvent[] = [];
  private uid: string | null = null;
  private timer: unknown = null;
  private inFlight = false;
  private failures = 0;
  private retryAt = 0;
  private readonly storage: StorageLike | null;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: QueueDeps) {
    this.storage = deps.storage ?? null;
    this.setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** How many events are waiting. */
  get size(): number {
    return this.events.length;
  }

  /** A copy of what is waiting (tests and diagnostics). */
  pending(): AccountEvent[] {
    return [...this.events];
  }

  /**
   * Take up what an earlier visit left behind, if it belongs to the account that
   * is signed in now. Call once after sign-in is known.
   */
  restore(): void {
    const uid = this.deps.accountId();
    this.uid = uid;
    this.events = [];
    if (!uid || !this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const stored = JSON.parse(raw) as Stored;
      if (stored.uid !== uid || !Array.isArray(stored.events)) {
        this.storage.removeItem(STORAGE_KEY); // someone else's leftovers
        return;
      }
      this.events = stored.events.filter((event) => event && typeof event.type === 'string').slice(-MAX_QUEUED);
    } catch {
      this.storage.removeItem(STORAGE_KEY); // corrupt: start clean rather than crash
    }
    if (this.events.length > 0) this.schedule(0);
  }

  /** Queue an event. Returns false (and keeps nothing) when nobody is signed in. */
  push(event: AccountEvent): boolean {
    const uid = this.deps.accountId();
    if (!uid) return false;
    if (uid !== this.uid) {
      // The account changed under us (another tab signed in): never mix two people's events.
      this.uid = uid;
      this.events = [];
    }
    if (event.type === 'play') {
      const existing = this.events.findIndex((e) => e.type === 'play' && e.client_id === event.client_id);
      if (existing >= 0) {
        this.events[existing] = event; // a progress update replaces the earlier report
        this.save();
        this.schedule(FLUSH_DELAY_MS);
        return true;
      }
    }
    this.events.push(event);
    if (this.events.length > MAX_QUEUED) this.events.splice(0, this.events.length - MAX_QUEUED);
    this.save();
    this.schedule(FLUSH_DELAY_MS);
    return true;
  }

  /**
   * Send what is waiting. Resolves when this pass is done; it never rejects.
   * `keepalive` lets the request outlive the page (use it while the tab is closing).
   */
  async flush(options: { keepalive?: boolean; force?: boolean } = {}): Promise<void> {
    this.cancelTimer();
    if (this.inFlight || this.events.length === 0 || !this.deps.accountId()) return;
    if (!options.force && this.now() < this.retryAt) {
      this.schedule(this.retryAt - this.now());
      return;
    }
    this.inFlight = true;
    try {
      while (this.events.length > 0) {
        const batch = this.events.slice(0, BATCH_SIZE);
        try {
          await this.deps.send(batch, { keepalive: options.keepalive ?? false });
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (isPermanentRejection(status)) {
            // The server will never take these (or the account is gone): drop them
            // rather than retrying forever and blocking everything behind them.
            this.removeSent(batch);
            this.failures = 0;
            continue;
          }
          this.failures += 1;
          const waitHint = (error as { retryAfter?: number }).retryAfter;
          const backoff = Math.min(MAX_BACKOFF_MS, FLUSH_DELAY_MS * 2 ** (this.failures - 1));
          const wait = Math.max(backoff, typeof waitHint === 'number' ? waitHint * 1000 : 0);
          this.retryAt = this.now() + wait;
          this.save();
          if (!options.keepalive) this.schedule(wait);
          return;
        }
        this.failures = 0;
        this.retryAt = 0;
        this.removeSent(batch);
        this.save(); // after every batch, so a closing tab never re-sends what the server already has
      }
    } finally {
      this.inFlight = false;
      this.save();
    }
  }

  /** Forget everything: sign-out, or a different account taking over. */
  clear(): void {
    this.cancelTimer();
    this.events = [];
    this.uid = null;
    this.failures = 0;
    this.retryAt = 0;
    try {
      this.storage?.removeItem(STORAGE_KEY);
    } catch {
      /* nothing to clean up */
    }
  }

  private removeSent(batch: AccountEvent[]): void {
    const sent = new Set(batch);
    // Identity, not position: a progress update may have replaced an entry mid-flight.
    this.events = this.events.filter((event) => !sent.has(event));
  }

  private schedule(ms: number): void {
    if (this.timer !== null) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.flush();
    }, Math.max(0, ms));
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private now(): number {
    return Date.now();
  }

  private save(): void {
    if (!this.storage || !this.uid) return;
    try {
      if (this.events.length === 0) this.storage.removeItem(STORAGE_KEY);
      else this.storage.setItem(STORAGE_KEY, JSON.stringify({ uid: this.uid, events: this.events } satisfies Stored));
    } catch {
      /* storage full or unavailable: the in-memory queue still delivers this session */
    }
  }
}
