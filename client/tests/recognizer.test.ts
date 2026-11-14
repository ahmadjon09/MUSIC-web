// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api';
import { Recognizer, pickMimeType, type RecognizerDeps, type RecognizerState } from '../src/features/recognizer';
import type { RecognitionResponse } from '../src/lib/types';
import { makeTrack } from './helpers';

class FakeRecorder {
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio-bytes'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const found = (): RecognitionResponse => ({
  matched: true,
  elapsed_ms: 900,
  result: { title: 'Sevgi', artist: 'Rayhon', cover_url: null, background_url: null, key: 'k', album: null, released: null, genre: null },
  primary: makeTrack('p1'),
  matches: [makeTrack('p2'), makeTrack('p3'), makeTrack('p4'), makeTrack('p5'), makeTrack('p6')],
});

function setup(overrides: Partial<RecognizerDeps> = {}) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const recorder = new FakeRecorder();
  const meterStop = vi.fn();
  const identify = vi.fn(async (_clip: Blob) => found());
  const deps: RecognizerDeps = {
    identify,
    getUserMedia: vi.fn(async () => stream),
    createRecorder: () => recorder as unknown as MediaRecorder,
    meter: () => ({ read: () => 0.5, stop: meterStop }),
    durationMs: 2000,
    ...overrides,
  };
  const recognizer = new Recognizer(deps);
  const phases: string[] = [];
  recognizer.subscribe((state: RecognizerState) => phases.push(state.phase));
  return { recognizer, recorder, track, identify, meterStop, phases, deps };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('MediaRecorder', { isTypeSupported: (t: string) => t === 'audio/webm' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a successful recognition', () => {
  it('asks, listens, identifies, and returns the song with its matches', async () => {
    const { recognizer, phases, identify } = setup();
    await recognizer.start();
    expect(recognizer.current.phase).toBe('listening');
    await vi.advanceTimersByTimeAsync(2200); // the clip is full: it stops by itself
    await vi.runAllTimersAsync();
    // `listening` repeats every tick with fresh progress; the sequence of phases is what matters.
    expect(phases.filter((phase, i) => phase !== phases[i - 1])).toEqual(['asking', 'listening', 'identifying', 'found']);
    const state = recognizer.current;
    expect(state.phase).toBe('found');
    if (state.phase === 'found') {
      expect(state.response.result?.title).toBe('Sevgi');
      expect(state.response.matches.length).toBeGreaterThanOrEqual(5);
    }
    const clip = identify.mock.calls[0]![0];
    expect(clip.size).toBeGreaterThan(0);
    expect(clip.type).toBe('audio/webm;codecs=opus');
  });

  it('can be stopped early by the listener', async () => {
    const { recognizer, identify } = setup();
    await recognizer.start();
    await vi.advanceTimersByTimeAsync(600);
    recognizer.stop();
    await vi.runAllTimersAsync();
    expect(identify).toHaveBeenCalledTimes(1);
    expect(recognizer.current.phase).toBe('found');
  });

  it('reports progress while listening, with a level for the animation', async () => {
    const { recognizer } = setup();
    await recognizer.start();
    await vi.advanceTimersByTimeAsync(500);
    const state = recognizer.current;
    expect(state.phase).toBe('listening');
    if (state.phase === 'listening') {
      expect(state.elapsed).toBeGreaterThanOrEqual(400);
      expect(state.level).toBe(0.5);
    }
  });
});

describe('the microphone is released as soon as recording ends', () => {
  it('before the clip is even sent', async () => {
    let releasedBeforeSend = false;
    const { recognizer, track } = setup({
      identify: async () => {
        releasedBeforeSend = track.stop.mock.calls.length > 0;
        return found();
      },
    });
    await recognizer.start();
    recognizer.stop();
    await vi.runAllTimersAsync();
    expect(releasedBeforeSend).toBe(true);
  });

  it('when the attempt is cancelled, and nothing is sent', async () => {
    const { recognizer, track, identify, meterStop } = setup();
    await recognizer.start();
    await vi.advanceTimersByTimeAsync(500);
    recognizer.cancel();
    await vi.runAllTimersAsync();
    expect(track.stop).toHaveBeenCalled();
    expect(meterStop).toHaveBeenCalled();
    expect(identify).not.toHaveBeenCalled();
    expect(recognizer.current.phase).toBe('idle');
  });

  it('even when it is cancelled while the permission prompt is still up', async () => {
    let grant: (stream: MediaStream) => void = () => undefined;
    const track = { stop: vi.fn() };
    const { recognizer } = setup({ getUserMedia: () => new Promise<MediaStream>((resolve) => (grant = resolve)) });
    const pending = recognizer.start();
    recognizer.cancel();
    grant({ getTracks: () => [track] } as unknown as MediaStream);
    await pending;
    expect(track.stop).toHaveBeenCalled(); // a stream that arrives late is dropped, not kept open
    expect(recognizer.current.phase).toBe('idle');
  });
});

describe('what can go wrong, said plainly', () => {
  it.each([
    ['NotAllowedError', 'blocked'],
    ['SecurityError', 'blocked'],
    ['NotFoundError', 'unsupported'],
    ['NotReadableError', 'unsupported'],
  ])('%s becomes %s', async (name, phase) => {
    const { recognizer } = setup({ getUserMedia: async () => { throw Object.assign(new Error('x'), { name }); } });
    await recognizer.start();
    expect(recognizer.current.phase).toBe(phase);
  });

  it('is unsupported when the browser cannot record at all', async () => {
    const { recognizer } = setup({ getUserMedia: undefined, createRecorder: undefined });
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: undefined });
    vi.stubGlobal('MediaRecorder', undefined);
    await recognizer.start();
    expect(recognizer.current.phase).toBe('unsupported');
  });

  it('is unsupported if the recorder cannot be created, and the microphone is let go', async () => {
    const { recognizer, track } = setup({ createRecorder: () => { throw new Error('no recorder'); } });
    await recognizer.start();
    expect(recognizer.current.phase).toBe('unsupported');
    expect(track.stop).toHaveBeenCalled();
  });

  it('says nothing was found when the identifier recognises nothing', async () => {
    const { recognizer } = setup({ identify: async () => ({ matched: false, elapsed_ms: 1, result: null, primary: null, matches: [] }) });
    await recognizer.start();
    recognizer.stop();
    await vi.runAllTimersAsync();
    expect(recognizer.current.phase).toBe('missed');
  });

  it.each([
    [new ApiError('x', 'network_error', 0), 'offline'],
    [new ApiError('x', 'rate_limited', 429), 'busy'],
    [new ApiError('x', 'upstream_unreachable', 502), 'generic'],
    [new Error('anything'), 'generic'],
  ] as const)('a failed upload (%#) is reported as %s, never as raw text', async (error, reason) => {
    const { recognizer } = setup({ identify: async () => { throw error; } });
    await recognizer.start();
    recognizer.stop();
    await vi.runAllTimersAsync();
    expect(recognizer.current).toEqual({ phase: 'failed', reason });
  });

  it('ignores a second tap while it is already working', async () => {
    const { recognizer, deps } = setup();
    await recognizer.start();
    await recognizer.start();
    await recognizer.start();
    expect(deps.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('can try again after a failure', async () => {
    const { recognizer, deps } = setup({ getUserMedia: vi.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotAllowedError' })).mockResolvedValue({ getTracks: () => [] } as unknown as MediaStream) });
    await recognizer.start();
    expect(recognizer.current.phase).toBe('blocked');
    await recognizer.start();
    expect(recognizer.current.phase).toBe('listening');
    expect(deps.getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('a late answer from an abandoned attempt does not surface', async () => {
    let answer: (response: RecognitionResponse) => void = () => undefined;
    const { recognizer } = setup({ identify: () => new Promise<RecognitionResponse>((resolve) => (answer = resolve)) });
    await recognizer.start();
    recognizer.stop();
    await vi.advanceTimersByTimeAsync(10);
    expect(recognizer.current.phase).toBe('identifying');
    recognizer.cancel();
    answer(found());
    await vi.runAllTimersAsync();
    expect(recognizer.current.phase).toBe('idle');
  });

  it('keeps going without the level animation if the meter cannot start', async () => {
    const { recognizer } = setup({ meter: () => { throw new Error('no audio context'); } });
    await recognizer.start();
    expect(recognizer.current.phase).toBe('listening');
  });
});

describe('choosing a recording format', () => {
  it('takes the first the browser supports, best for identification first', () => {
    expect(pickMimeType((t) => t === 'audio/mp4' || t === 'audio/webm')).toBe('audio/webm');
    expect(pickMimeType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickMimeType(() => false)).toBeUndefined();
  });
});
