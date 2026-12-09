/**
 * The element's retry contract, without a browser.
 *
 * The bug this file began with: `recover()` reloads the track through
 * `loadTrack()`, and that used to reset the retry counter — so a track whose
 * source kept failing was retried forever instead of being given up on after
 * three attempts. The other half: a recovery reload restarted the track at
 * 0:00 because it never carried the playhead across.
 *
 * `recover()` waits on a real timer before reloading, so each failure is driven
 * with fake timers and asserted on the visible effect (the `failed` event, the
 * element's seek target).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = () => void;

/** The slice of HTMLAudioElement the module touches. */
class FakeAudio {
  listeners = new Map<string, Set<Listener>>();
  currentTime = 0;
  duration = 200;
  paused = true;
  volume = 1;
  playCalls = 0;
  source = "";
  readyState = 0;

  get src(): string {
    return this.source;
  }
  set src(value: string) {
    this.source = value;
    this.currentTime = 0;
  }
  addEventListener(type: string, listener: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
  pause(): void {
    this.paused = true;
    this.emit("pause");
  }
  play(): Promise<void> {
    this.paused = false;
    this.playCalls += 1;
    this.emit("playing");
    return Promise.resolve();
  }
  load(): void {
    this.readyState = 0;
  }
}

let el: FakeAudio;
let element: typeof import("./element");

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  el = new FakeAudio();
  vi.stubGlobal("Audio", class {
    constructor() {
      return el;
    }
  } as unknown as typeof Audio);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const match = /\/api\/v1\/resolve\/([^?/]+)/.exec(String(input));
      if (match) {
        return new Response(
          JSON.stringify({
            track_id: match[1],
            stream_url: `/stream/${match[1]}?sig=test`,
            expires_at: Math.floor(Date.now() / 1000) + 600,
            duration_ms: 210_000,
            format: "audio/mpeg",
            prefetch_url: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ token: "t", expires_at: Math.floor(Date.now() / 1000) + 1800 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  element = await import("./element");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Run one recover() to completion, letting its backoff timer elapse. */
async function oneRecovery(): Promise<boolean> {
  const result = element.recover("error");
  await vi.runAllTimersAsync();
  return result;
}

describe("recover", () => {
  it("gives up after three attempts instead of retrying a dying source forever", async () => {
    await element.loadTrack("111");
    expect(element.currentId()).toBe("111");

    const failed: string[] = [];
    element.onAudio("failed", (reason) => failed.push(String(reason)));

    // Three attempts are allowed; the fourth failure is the one that gives up.
    expect(await oneRecovery()).toBe(true);
    expect(await oneRecovery()).toBe(true);
    expect(await oneRecovery()).toBe(true);
    expect(await oneRecovery()).toBe(false);
    expect(failed).toEqual(["error"]);
  });

  it("a real track change resets the budget so the next track gets its own retries", async () => {
    await element.loadTrack("111");
    for (let i = 0; i < 4; i += 1) await oneRecovery();
    expect(await oneRecovery()).toBe(false); // 111 is out of retries

    await element.loadTrack("222");
    expect(await oneRecovery()).toBe(true); // a fresh track starts over
  });

  it("resumes a recovery reload where the listener was, not at 0:00", async () => {
    await element.loadTrack("111");
    el.currentTime = 95;
    el.emit("loadedmetadata");

    const result = element.recover("error");
    await vi.runAllTimersAsync();
    await result;

    // The fresh source reports its metadata; the module seeks to the saved spot.
    el.currentTime = 123;
    el.emit("loadedmetadata");
    expect(el.currentTime).toBe(95);
  });

  it("still starts a real track change at zero", async () => {
    await element.loadTrack("111");
    el.currentTime = 42;
    await element.loadTrack("222");
    expect(el.currentTime).toBe(0);
  });
});
