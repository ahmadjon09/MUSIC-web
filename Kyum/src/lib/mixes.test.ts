import { describe, expect, it } from "vitest";
import { buildDailyMix, buildDiscoveries, buildOnRepeat, buildMixes } from "./mixes";
import type { Track } from "./types";

const NOW = 1_700_000_000;

function track(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: `Artist ${id}`,
    duration_ms: 200_000,
    source: "test",
    genre: "pop",
    plays: 1000,
    created_at: NOW - 40 * 24 * 3600,
    ...overrides,
  };
}

describe("buildDailyMix", () => {
  const pool = [
    track("a1", { genre: "pop", artist: "Alpha" }),
    track("a2", { genre: "pop", artist: "Alpha" }),
    track("a3", { genre: "pop", artist: "Alpha" }),
    track("b1", { genre: "rock", artist: "Beta" }),
    track("c1", { genre: "pop", artist: "Gamma" }),
    track("recent", { genre: "pop", artist: "Delta" }),
  ];
  const history = [
    { id: "c1", at: NOW - 3 * 24 * 3600 },
    { id: "recent", at: NOW - 3600 }, // played today → excluded
  ];

  it("favours the genres the listener actually plays", () => {
    const mix = buildDailyMix(pool, history, NOW);
    const ids = mix.tracks.map((t) => t.id);
    expect(ids).toContain("a1");
    expect(ids).toContain("c1");
    expect(ids.length).toBeGreaterThan(0);
  });

  it("never repeats a track played in the last 24 hours", () => {
    const mix = buildDailyMix(pool, history, NOW);
    expect(mix.tracks.map((t) => t.id)).not.toContain("recent");
  });

  it("caps a single artist at three tracks", () => {
    const bigPool = Array.from({ length: 8 }, (_, i) => track(`solo${i}`, { artist: "Solo", genre: "rock" }));
    const mix = buildDailyMix(bigPool, [], NOW);
    expect(mix.tracks.length).toBeLessThanOrEqual(3);
  });
});

describe("buildDiscoveries", () => {
  it("leaves out everything already heard and prefers new tracks", () => {
    const pool = [
      track("old", { created_at: NOW - 400 * 24 * 3600, plays: 5 }),
      track("fresh", { created_at: NOW - 2 * 24 * 3600, plays: 5 }),
      track("heard", { created_at: NOW - 2 * 24 * 3600 }),
    ];
    const mix = buildDiscoveries(pool, [{ id: "heard", at: NOW - 1000 }], NOW);
    const ids = mix.tracks.map((t) => t.id);
    expect(ids).not.toContain("heard");
    expect(ids.indexOf("fresh")).toBeLessThan(ids.indexOf("old"));
  });
});

describe("buildOnRepeat", () => {
  it("orders likes newest first and drops ids missing from the pool", () => {
    const pool = [track("x"), track("y")];
    const mix = buildOnRepeat(pool, { x: 10, y: 20, ghost: 30 });
    expect(mix.tracks.map((t) => t.id)).toEqual(["y", "x"]);
  });
});

describe("buildMixes", () => {
  it("drops empty shelves", () => {
    const mixes = buildMixes([], [], {}, NOW);
    expect(mixes).toHaveLength(0);
  });
  it("produces the three shelves when there is data", () => {
    const mixes = buildMixes([track("z")], [], { z: 1 }, NOW);
    expect(mixes.map((m) => m.id)).toEqual(["daily-mix", "discoveries", "on-repeat"]);
  });
});
