/**
 * Listening for a song, as an explicit state machine.
 *
 *   idle → asking → listening → identifying → found | missed
 *                ↘ blocked | unsupported | failed        (and back to idle)
 *
 * Kept free of React so every branch can be tested: the microphone permission being
 * refused, no microphone at all, a recording that is cut short, a connection that drops
 * while identifying. The one rule that matters beyond the states: the microphone is
 * released the moment recording stops (or the screen is left), so the browser's
 * "recording" indicator never outlives what the listener asked for.
 */
import { ApiError } from '../lib/api';
import type { RecognitionResponse } from '../lib/types';

export type RecognizerState =
  | { phase: 'idle' }
  | { phase: 'asking' }
  | { phase: 'listening'; elapsed: number; level: number }
  | { phase: 'identifying' }
  | { phase: 'found'; response: RecognitionResponse }
  | { phase: 'missed' }
  | { phase: 'blocked' }
  | { phase: 'unsupported' }
  | { phase: 'failed'; reason: 'offline' | 'busy' | 'generic' };

export interface RecognizerDeps {
  /** Send the recording; resolves with what was found. */
  identify: (clip: Blob) => Promise<RecognitionResponse>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createRecorder?: (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder;
  /** Milliseconds of audio to capture. The identifier needs a few seconds, not a song. */
  durationMs?: number;
  /** A level meter for the animation: returns 0..1 now, and a way to stop. */
  meter?: (stream: MediaStream) => { read: () => number; stop: () => void };
  setInterval?: (callback: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

const TICK_MS = 100;

/** The first container the browser can record in, best for identification first. */
export function pickMimeType(isSupported: (type: string) => boolean = (t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)): string | undefined {
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(isSupported);
}

export class Recognizer {
  private state: RecognizerState = { phase: 'idle' };
  private listeners = new Set<(state: RecognizerState) => void>();
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private meter: { read: () => number; stop: () => void } | null = null;
  private timer: unknown = null;
  private chunks: Blob[] = [];
  /** Bumped by every start and cancel: a late event from an abandoned attempt is ignored. */
  private run = 0;
  readonly durationMs: number;

  constructor(private readonly deps: RecognizerDeps) {
    this.durationMs = deps.durationMs ?? 8000;
  }

  get current(): RecognizerState {
    return this.state;
  }

  subscribe(listener: (state: RecognizerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: RecognizerState): void {
    this.state = state;
    this.listeners.forEach((listener) => listener(state));
  }

  /** Is there any way to record here at all? (An insecure page or an old browser has none.) */
  supported(): boolean {
    const getUserMedia = this.deps.getUserMedia ?? (typeof navigator !== 'undefined' ? navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices) : undefined);
    const recorder = this.deps.createRecorder ?? (typeof MediaRecorder !== 'undefined' ? (s: MediaStream, o?: MediaRecorderOptions) => new MediaRecorder(s, o) : undefined);
    return Boolean(getUserMedia && recorder);
  }

  async start(): Promise<void> {
    if (['asking', 'listening', 'identifying'].includes(this.state.phase)) return; // a second tap changes nothing
    const run = ++this.run;
    if (!this.supported()) return this.set({ phase: 'unsupported' });

    this.set({ phase: 'asking' });
    const getUserMedia = this.deps.getUserMedia ?? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let stream: MediaStream;
    try {
      // Raw audio: echo cancellation and noise suppression are built for voices and strip the music.
      stream = await getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (error) {
      if (run !== this.run) return;
      const name = (error as { name?: string }).name;
      return this.set({ phase: name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError' ? 'unsupported' : 'blocked' });
    }
    if (run !== this.run) {
      stream.getTracks().forEach((track) => track.stop()); // cancelled while the permission prompt was up
      return;
    }

    this.stream = stream;
    this.chunks = [];
    const mimeType = pickMimeType();
    const createRecorder = this.deps.createRecorder ?? ((s, o) => new MediaRecorder(s, o));
    try {
      this.recorder = createRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      this.release();
      return this.set({ phase: 'unsupported' });
    }
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    this.recorder.onstop = () => void this.finish(run);
    this.recorder.onerror = () => {
      if (run === this.run) {
        this.release();
        this.set({ phase: 'failed', reason: 'generic' });
      }
    };

    try {
      this.meter = this.deps.meter?.(stream) ?? null;
    } catch {
      this.meter = null; // an animation is not worth failing for
    }
    const started = Date.now();
    const setTimer = this.deps.setInterval ?? ((cb, ms) => setInterval(cb, ms));
    this.timer = setTimer(() => {
      if (run !== this.run) return;
      const elapsed = Date.now() - started;
      if (elapsed >= this.durationMs) return this.stop();
      this.set({ phase: 'listening', elapsed, level: this.meter?.read() ?? 0 });
    }, TICK_MS);
    this.recorder.start();
    this.set({ phase: 'listening', elapsed: 0, level: 0 });
  }

  /** Stop listening and identify what was heard. */
  stop(): void {
    if (this.state.phase !== 'listening' || !this.recorder) return;
    this.clearTimer();
    if (this.recorder.state !== 'inactive') this.recorder.stop();
  }

  /** Abandon the attempt: nothing is sent, the microphone is released. */
  cancel(): void {
    this.run += 1;
    this.clearTimer();
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* already stopped */
        }
      }
    }
    this.release();
    this.chunks = [];
    this.set({ phase: 'idle' });
  }

  reset(): void {
    this.cancel();
  }

  private async finish(run: number): Promise<void> {
    if (run !== this.run) return;
    const type = this.recorder?.mimeType || this.chunks[0]?.type || 'audio/webm';
    const clip = new Blob(this.chunks, { type });
    this.chunks = [];
    this.release(); // the microphone is free from here on, whatever happens next
    this.set({ phase: 'identifying' });
    try {
      const response = await this.deps.identify(clip);
      if (run !== this.run) return;
      this.set(response.matched ? { phase: 'found', response } : { phase: 'missed' });
    } catch (error) {
      if (run !== this.run) return;
      const offline = (typeof navigator !== 'undefined' && navigator.onLine === false) || (error instanceof ApiError && (error.status === 0 || error.code === 'network_error'));
      const busy = error instanceof ApiError && (error.status === 429 || error.code === 'rate_limited');
      this.set({ phase: 'failed', reason: offline ? 'offline' : busy ? 'busy' : 'generic' });
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) (this.deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>)))(this.timer);
    this.timer = null;
  }

  private release(): void {
    this.clearTimer();
    this.meter?.stop();
    this.meter = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.recorder = null;
  }
}

/** A real level meter on a real stream, for the pulsing rings. */
export function audioLevelMeter(stream: MediaStream): { read: () => number; stop: () => void } {
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const context = new Context();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);
  return {
    read: () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const sample of data) sum += ((sample - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(sum / data.length) * 4);
    },
    stop: () => void context.close().catch(() => undefined),
  };
}
