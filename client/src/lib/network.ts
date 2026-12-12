/**
 * How good the connection is, for the two things that cost a weak one the most:
 * pictures and audio.
 *
 * Two inputs, both cheap:
 *  - the browser's own hint (`navigator.connection.effectiveType`, `saveData`) when
 *    it exists — Chrome, Edge and Android WebView have it, Safari does not;
 *  - what the app itself measures: the round trip of a real API call, and whether a
 *    track recently had to buffer. A measuring hook is what makes this work on a
 *    browser with no `connection` object at all.
 *
 * The result is one of three levels. It only ever changes on evidence, never on a
 * timer, and a better reading needs less proof than a worse one: dropping to `slow`
 * takes one bad sample, climbing back takes two good ones in a row. Being wrong in
 * the cautious direction costs a slightly blurry cover; being wrong the other way
 * costs a stall in the middle of a song.
 */

export type NetworkLevel = 'fast' | 'medium' | 'slow';

interface ConnectionHint {
  effectiveType?: string;
  saveData?: boolean;
  downlink?: number;
  rtt?: number;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/** Higher wins when both the hint and the measurements have an opinion. */
const RANK: Record<NetworkLevel, number> = { slow: 0, medium: 1, fast: 2 };

const listeners = new Set<() => void>();
let level: NetworkLevel = 'fast';
let measured: NetworkLevel | null = null;
let fromHint: NetworkLevel | null = null;
let goodStreak = 0;
let badStreak = 0;
/** The fewest bytes a cover is fetched at, and whether to fetch at all beyond the fold. */
let subscribed = false;

function hintConnection(): ConnectionHint | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const nav = navigator as Navigator & { connection?: ConnectionHint };
  return nav.connection;
}

function levelFromHint(hint: ConnectionHint | undefined): NetworkLevel | null {
  if (!hint) return null;
  if (hint.saveData) return 'slow';
  switch (hint.effectiveType) {
    case 'slow-2g':
    case '2g':
      return 'slow';
    case '3g':
      return 'medium';
    case '4g':
    case '5g':
      return 'fast';
    default:
      break;
  }
  const rtt = hint.rtt ?? 0;
  const downlink = hint.downlink ?? 0;
  if (rtt >= 600 || (downlink > 0 && downlink < 1)) return 'slow';
  if (rtt >= 240 || (downlink > 0 && downlink < 3)) return 'medium';
  return null;
}

function publish(): void {
  const next = [measured, fromHint]
    .filter((value): value is NetworkLevel => value !== null)
    .sort((a, b) => RANK[a] - RANK[b])[0] ?? 'fast';
  if (next === level) return;
  level = next;
  for (const listener of listeners) listener();
}

/**
 * A measurement from a real request. `rtt` is what one API round trip cost, `stalled`
 * is true for a track that had to stop and buffer.
 *
 * The thresholds are generous on purpose: 700 ms of round trip is already slow enough
 * that a 300 px cover competes with the music, and a stall means bytes are not
 * arriving fast enough to play, whatever the header said.
 */
export function reportNetwork(input: { rtt?: number; stalled?: boolean }): void {
  let reading: NetworkLevel | null = null;
  if (input.stalled) reading = 'slow';
  else if (typeof input.rtt === 'number' && Number.isFinite(input.rtt)) {
    if (input.rtt >= 1400) reading = 'slow';
    else if (input.rtt >= 700) reading = 'medium';
    else if (input.rtt <= 250) reading = 'fast';
  }
  if (reading === null) return;

  if (reading === 'fast') {
    badStreak = 0;
    goodStreak += 1;
  } else {
    goodStreak = 0;
    badStreak += 1;
  }
  // One bad sample is enough to be careful; two good ones to trust the connection again.
  if (reading !== 'fast' || goodStreak >= 2) {
    measured = reading;
    publish();
  }
}

/** Back to guessing from the hint alone (a reconnect, a new page). */
export function resetNetwork(): void {
  measured = null;
  goodStreak = 0;
  badStreak = 0;
  fromHint = levelFromHint(hintConnection());
  publish();
}

function readHint(): void {
  const hint = hintConnection();
  const reading = levelFromHint(hint);
  if (reading !== null) {
    fromHint = reading;
    publish();
  }
}

function start(): void {
  if (subscribed) return;
  subscribed = true;
  readHint();
  hintConnection()?.addEventListener?.('change', readHint);
  // A session whose window went away (a worker, a test) still has a hint; only the
  // reconnect listener needs one.
  if (typeof window !== 'undefined') window.addEventListener('online', resetNetwork);
}

export function networkLevel(): NetworkLevel {
  start();
  return level;
}

// A page that never asks still starts with the browser's own opinion, not with the
// optimistic default: the first cover should already be the right size.
start();

export function subscribeNetwork(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface NetworkProfile {
  /** Which of the three API-published cover sizes to load, or null to skip covers. */
  artworkSize: 120 | 300 | 600;
  /** Fetch covers past the first screen. False when the connection cannot carry them. */
  loadLazyArtwork: boolean;
  /** How many covers may be decoded at once: bandwidth and main thread both matter. */
  concurrentArtwork: number;
  /** Ask the player for the high quality audio rung. */
  highQualityAudio: boolean;
}

const PROFILES: Record<NetworkLevel, NetworkProfile> = {
  fast: { artworkSize: 600, loadLazyArtwork: true, concurrentArtwork: 6, highQualityAudio: true },
  medium: { artworkSize: 300, loadLazyArtwork: true, concurrentArtwork: 4, highQualityAudio: true },
  slow: { artworkSize: 120, loadLazyArtwork: false, concurrentArtwork: 2, highQualityAudio: false },
};

export function networkProfile(forLevel: NetworkLevel = level): NetworkProfile {
  return PROFILES[forLevel];
}

/**
 * A limit on how many images decode at once.
 *
 * A list can hold a hundred covers; letting the browser start every one at the same
 * moment means a hundred sockets competing with the audio download, and on a phone it
 * is the main thread that notices first. Two or three at a time keeps a fast
 * connection looking the same (it finishes each in milliseconds) and a slow one
 * usable.
 */
class ArtworkLimiter {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private limit: number) {}

  setLimit(limit: number): void {
    this.limit = Math.max(1, limit);
    this.drain();
  }

  get busy(): boolean {
    return this.active >= this.limit;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(() => {
        this.active += 1;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.active = Math.max(0, this.active - 1);
            this.drain();
          });
      });
      this.drain();
    });
  }

  private drain(): void {
    while (this.active < this.limit && this.queue.length > 0) {
      this.queue.shift()!();
    }
  }
}

export const artworkLimiter = new ArtworkLimiter(PROFILES[level].concurrentArtwork);
subscribeNetwork(() => artworkLimiter.setLimit(networkProfile().concurrentArtwork));
