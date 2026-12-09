/**
 * The one <audio> element that belongs to the app, not to a page.
 * It is created lazily on the client and never remounts, which is what makes
 * the player route-based: navigation changes the URL, not the sound.
 */

import { absoluteStreamUrl } from "@/lib/api";

type EventName =
  | "time"
  | "duration"
  | "state"
  | "ended"
  /** Retryable: the element itself failed or went quiet — try again. */
  | "error"
  /** Retries exhausted: the store should skip this track. */
  | "failed"
  | "stalled";

type Handler = (payload?: unknown) => void;

const listeners = new Map<EventName, Set<Handler>>();

export function onAudio(event: EventName, handler: Handler): () => void {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(handler);
  return () => listeners.get(event)?.delete(handler);
}

function emit(event: EventName, payload?: unknown): void {
  listeners.get(event)?.forEach((handler) => handler(payload));
}

let el: HTMLAudioElement | null = null;
/** The track id whose ticket is currently loaded. */
let loadedId: string | null = null;
/** Bumped on every load so stale async resolutions cannot clobber a new track. */
let loadToken = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
/** The pending "seek here once the new source reports metadata" handler. */
let restore: (() => void) | null = null;

function detachRestore(): void {
  if (restore) el?.removeEventListener("loadedmetadata", restore);
  restore = null;
}

function ensureElement(): HTMLAudioElement {
  if (el) return el;
  el = new Audio();
  el.preload = "auto";
  el.addEventListener("timeupdate", () => emit("time", el!.currentTime));
  el.addEventListener("loadedmetadata", () => emit("duration", el!.duration));
  el.addEventListener("play", () => emit("state", "playing"));
  el.addEventListener("pause", () => emit("state", "paused"));
  el.addEventListener("ended", () => emit("ended"));
  el.addEventListener("stalled", () => emit("stalled"));
  el.addEventListener("error", () => emit("error"));
  return el;
}

/** A ticket expires in 10 minutes; long sessions must not notice. */
async function ticketUrl(trackId: string): Promise<string> {
  const { api } = await import("@/lib/api");
  const ticket = await api.resolve(trackId);
  return absoluteStreamUrl(ticket.stream_url);
}

/**
 * Point the element at a track. Resolves once the source is set; playback
 * starts with `resume()`. A stale resolution (user skipped) is dropped by
 * comparing the token captured when this call began.
 *
 * `startAt` carries a position across a *recovery* reload (the signed URL
 * expired mid-track). A real track change never passes one: `retries` resets
 * only then, so the retry budget survives the reloads `recover()` makes.
 */
export async function loadTrack(trackId: string, options: { recover?: boolean; startAt?: number } = {}): Promise<void> {
  const token = ++loadToken;
  const audio = ensureElement();
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const url = await ticketUrl(trackId);
  if (token !== loadToken) return; // the listener moved on
  const sameTrack = loadedId === trackId;
  loadedId = trackId;
  // A track change starts the budget over; a retry of the same track must not,
  // or `recover()` would reload forever instead of giving up.
  if (!sameTrack && !options.recover) retries = 0;
  // A restore queued for the outgoing source must never fire on this one: that
  // is how a fresh track used to inherit the previous track's playhead.
  detachRestore();
  audio.src = url;
  audio.load();
  if (options.startAt !== undefined && options.startAt > 0) {
    const seekTo = options.startAt;
    restore = () => {
      detachRestore();
      if (token === loadToken) audio.currentTime = seekTo;
    };
    audio.addEventListener("loadedmetadata", restore);
  }
  emit("state", "loading");
}

/**
 * Called when playback fails: re-resolve the same track and resume where the
 * listener was, backing off. After three attempts the track is really dead —
 * the store moves on instead of retrying it forever.
 */
export async function recover(reason: "error" | "stalled"): Promise<boolean> {
  if (!loadedId) return false;
  if (retries >= 3) {
    emit("failed", reason);
    return false;
  }
  retries += 1;
  const delay = 400 * 2 ** (retries - 1);
  await new Promise((resolve) => {
    retryTimer = setTimeout(resolve, delay);
  });
  const resumeAt = ensureElement().currentTime || 0;
  try {
    await loadTrack(loadedId, { recover: true, startAt: resumeAt });
    const audio = ensureElement();
    await audio.play();
    return true;
  } catch {
    return false;
  }
}

export function resume(): void {
  ensureElement()
    .play()
    .catch(() => emit("state", "paused"));
}

export function pause(): void {
  ensureElement().pause();
}

export function seek(seconds: number): void {
  const audio = ensureElement();
  if (Number.isFinite(seconds)) audio.currentTime = seconds;
  emit("time", audio.currentTime);
}

export function setVolume(value: number): void {
  ensureElement().volume = Math.min(1, Math.max(0, value));
}

export function currentId(): string | null {
  return loadedId;
}

/** Warm the origin for a track we are about to need (next in queue). */
export function prefetchTrack(trackId: string): void {
  void import("@/lib/api")
    .then(({ api }) => api.prefetch(trackId))
    .catch(() => undefined);
}
