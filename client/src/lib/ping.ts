/**
 * The connection badge: what a ping to the API costs right now, and whether the API
 * answered at all.
 *
 * One timer for the whole app, not one per component. It runs a cheap request every
 * few seconds while the tab is visible, backs off when the tab is hidden or the call
 * keeps failing, and stops entirely when the browser is offline (the offline banner
 * says what the listener needs to know then).
 *
 * The measurement is the whole round trip — DNS, TLS, the request, the answer — because
 * that is what the listener waits for. The API also reports its own time in a
 * `Server-Timing` header, and the difference between the two is the network's share;
 * the badge says "ping" and means the round trip, which is the honest number.
 */
import { useSyncExternalStore } from 'react';

export type PingState = 'idle' | 'pinging' | 'ok' | 'offline' | 'unreachable';

export interface ConnectionSnapshot {
  state: PingState;
  /** Round trip in milliseconds of the last successful ping. */
  ms: number | null;
  /** The worst recent round trip, so one lucky sample does not hide a bad link. */
  worstMs: number | null;
  /** When the last answer arrived (epoch ms). */
  at: number | null;
  /** Consecutive failed attempts. */
  failures: number;
}

const VISIBLE_INTERVAL_MS = 10_000;
const HIDDEN_INTERVAL_MS = 60_000;
const SLOW_AFTER_MS = 700;
const HISTORY = 5;

let snapshot: ConnectionSnapshot = { state: 'idle', ms: null, worstMs: null, at: null, failures: 0 };
let recent: number[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let inFlight: AbortController | null = null;
const listeners = new Set<() => void>();

function emit(next: Partial<ConnectionSnapshot>): void {
  const merged = { ...snapshot, ...next };
  if (
    merged.state === snapshot.state &&
    merged.ms === snapshot.ms &&
    merged.worstMs === snapshot.worstMs &&
    merged.failures === snapshot.failures &&
    merged.at === snapshot.at
  ) {
    return;
  }
  snapshot = merged;
  for (const listener of listeners) listener();
}

function nextDelay(): number {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return HIDDEN_INTERVAL_MS;
  // A failing API is pinged less often: the point of the badge is not to become load.
  if (snapshot.failures >= 3) return 30_000;
  if (snapshot.failures > 0) return 8_000;
  return VISIBLE_INTERVAL_MS;
}

function schedule(): void {
  if (!running) return;
  clearTimeout(timer);
  timer = setTimeout(() => void measure(), nextDelay());
}

/** One ping. Resolves with the round trip, or with null when it failed. */
async function measure(): Promise<number | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    emit({ state: 'offline', failures: snapshot.failures });
    schedule();
    return null;
  }
  inFlight?.abort();
  const controller = new AbortController();
  inFlight = controller;
  emit({ state: snapshot.state === 'idle' ? 'pinging' : snapshot.state });
  const startedAt = performance.now();
  try {
    const response = await fetch(`${__API_BASE__.replace(/\/$/, '')}/api/v1/ping`, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
      // A HEAD of a tiny route needs no session: the badge works before sign-in too,
      // which is also what lets it measure the raw round trip rather than a session
      // refresh.
      credentials: 'omit',
    });
    if (!response.ok) throw new Error(`ping_${response.status}`);
    const ms = Math.round(performance.now() - startedAt);
    recent = [...recent, ms].slice(-HISTORY);
    emit({
      state: 'ok',
      ms,
      worstMs: Math.max(...recent),
      at: Date.now(),
      failures: 0,
    });
    return ms;
  } catch (error) {
    if ((error as Error).name === 'AbortError') return null;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    emit({ state: offline ? 'offline' : 'unreachable', failures: snapshot.failures + 1 });
    return null;
  } finally {
    if (inFlight === controller) inFlight = null;
    schedule();
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') void measure();
  else schedule();
}

/** Start (or keep) the one timer. Safe to call from every mount. */
export function startPingWatch(): () => void {
  if (!running) {
    running = true;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    if (typeof window !== 'undefined') window.addEventListener('online', () => void measure());
    void measure();
  }
  return () => stopPingWatch();
}

export function stopPingWatch(): void {
  running = false;
  clearTimeout(timer);
  inFlight?.abort();
  inFlight = null;
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
}

/** Ping now — a pull to refresh, or the badge being tapped. */
export function pingNow(): Promise<number | null> {
  clearTimeout(timer);
  return measure();
}

export const pingClient = {
  snapshot: () => snapshot,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Force a fresh measurement; useful right after a reconnect. */
  ping: () => pingNow(),
};

function subscribe(listener: () => void): () => void {
  const stop = startPingWatch();
  const off = pingClient.subscribe(listener);
  return () => {
    off();
    stop();
  };
}

export function usePing(): ConnectionSnapshot {
  return useSyncExternalStore(subscribe, pingClient.snapshot, pingClient.snapshot);
}

/** The everyday words for a round trip, shared by the badge and the status page. */
export function pingTone(ms: number | null, state: PingState): 'ok' | 'warn' | 'danger' | 'idle' {
  if (state === 'offline' || state === 'unreachable') return 'danger';
  if (state === 'idle' || state === 'pinging' || ms === null) return 'idle';
  if (ms >= SLOW_AFTER_MS) return 'warn';
  return 'ok';
}
