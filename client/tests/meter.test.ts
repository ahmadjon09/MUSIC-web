import { describe, expect, it } from 'vitest';
import { ListeningMeter, MAX_STEP_S, contextCode, type PlayReport } from '../src/audio/meter';

function setup(options = {}) {
  const reports: PlayReport[] = [];
  let clock = 1_700_000_000_000;
  const meter = new ListeningMeter((r) => reports.push(r), { now: () => clock, nonce: () => 'run001', ...options });
  const track = (id: string, duration_ms = 200_000) => ({ id, duration_ms });
  /** Play `seconds` of normal playback in quarter-second ticks from `from`. */
  const play = (from: number, seconds: number) => {
    for (let t = 0.25; t <= seconds + 1e-9; t += 0.25) meter.tick(from + t);
    return from + seconds;
  };
  return { meter, reports, track, play, advance: (ms: number) => void (clock += ms) };
}

describe('counting listening time', () => {
  it('adds up the distance the playhead really moved', () => {
    const { meter, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 12);
    expect(meter.listenedMs).toBe(12_000);
  });

  it('does not count a seek, in either direction', () => {
    const { meter, track, play } = setup();
    meter.begin(track('a'), 'home');
    const at = play(0, 10);
    meter.tick(at + 90); // jumped forward without a seeked event: a large step is never normal playback
    meter.seeked(30); // and an explicit seek back
    play(30, 5);
    expect(meter.listenedMs).toBe(15_000);
  });

  it('does not count time that passes without the playhead moving (paused, buffering)', () => {
    const { meter, track, play, advance } = setup();
    meter.begin(track('a'), 'home');
    const at = play(0, 4);
    advance(60_000);
    for (let i = 0; i < 20; i += 1) meter.tick(at); // the element keeps reporting the same position
    expect(meter.listenedMs).toBe(4_000);
  });

  it('counts playback at twice the speed as the content that went by', () => {
    const { meter, track } = setup();
    meter.begin(track('a'), 'home');
    for (let i = 1; i <= 10; i += 1) meter.tick(i * 0.5); // 0.25s of wall time at 2x moves 0.5s
    expect(meter.listenedMs).toBe(5_000);
    expect(0.5).toBeLessThan(MAX_STEP_S);
  });

  it('ignores ticks when nothing is open', () => {
    const { meter, reports } = setup();
    meter.tick(5);
    meter.seeked(9);
    meter.finish('ended');
    meter.snapshot();
    expect(reports).toEqual([]);
  });
});

describe('what is reported when a play ends', () => {
  it('reports a finished track as completed, with its real duration and listening time', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a', 200_000), 'search');
    meter.setDuration(183.4); // the element's duration beats the catalogue's
    play(0, 183);
    meter.finish('ended');
    // Progress went out along the way (see below); the last report is the final one.
    expect(reports[reports.length - 1]).toEqual({
      type: 'play', client_id: 'run001-1', track_id: 'a', duration_ms: 183_400, listened_ms: 183_000, completed: true, context: 'search', at: 1_700_000_000_000,
    });
    expect(new Set(reports.map((r) => r.client_id)).size).toBe(1); // one play, however many reports
  });

  it('counts a skip near the end as finished (the listener heard the song)', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a', 100_000), 'home');
    play(0, 90);
    meter.finish('skipped');
    expect(reports[reports.length - 1]).toMatchObject({ completed: true, listened_ms: 90_000 });
  });

  it('records an early skip as a real, incomplete listen', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 7);
    meter.finish('skipped');
    expect(reports[0]).toMatchObject({ completed: false, listened_ms: 7_000 });
  });

  it('does not record an accidental tap: under three seconds and not finished', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 2);
    meter.finish('skipped');
    expect(reports).toEqual([]);
    expect(meter.open).toBe(false);
  });

  it('records a very short track that did play to its end', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('jingle', 2_000), 'home');
    play(0, 2);
    meter.finish('ended');
    expect(reports).toHaveLength(1);
  });

  it('finishing twice reports once', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 10);
    meter.finish('ended');
    meter.finish('skipped');
    expect(reports).toHaveLength(1);
  });
});

describe('moving between tracks', () => {
  it('closes the previous play as a skip when another track begins', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 20);
    meter.begin(track('b'), 'home');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ track_id: 'a', completed: false, listened_ms: 20_000 });
    expect(meter.listenedMs).toBe(0);
  });

  it('beginning the track that is already open changes nothing (the source was refreshed)', () => {
    const { meter, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 10);
    meter.begin(track('a'), 'home');
    expect(meter.listenedMs).toBe(10_000);
  });

  it('gives each play its own id, even when the same track plays again', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 10);
    meter.finish('ended');
    meter.begin(track('a'), 'home');
    play(0, 10);
    meter.finish('ended');
    expect(reports.map((r) => r.client_id)).toEqual(['run001-1', 'run001-2']);
  });

  it('starts counting from the playhead of the new track, not the old one', () => {
    const { meter, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 100);
    meter.begin(track('b'), 'home');
    meter.tick(0.25); // the new element starts at zero
    meter.tick(0.5);
    expect(meter.listenedMs).toBe(500);
  });
});

describe('progress reports', () => {
  it('reports every thirty seconds under the same id, so a dead tab still leaves a record', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a', 300_000), 'home');
    play(0, 95);
    const progress = reports.filter((r) => r.client_id === 'run001-1');
    expect(progress.map((r) => r.listened_ms)).toEqual([30_000, 60_000, 90_000]);
    expect(progress.every((r) => r.completed === false)).toBe(true);
    meter.finish('ended');
    expect(reports[reports.length - 1]).toMatchObject({ listened_ms: 95_000, completed: true });
  });

  it('snapshot reports without closing the play, and not before it is worth recording', () => {
    const { meter, reports, track, play } = setup();
    meter.begin(track('a'), 'home');
    play(0, 2);
    meter.snapshot();
    expect(reports).toEqual([]);
    play(2, 6);
    meter.snapshot();
    expect(reports).toHaveLength(1);
    expect(meter.open).toBe(true);
    play(8, 4);
    meter.finish('skipped');
    expect(reports.map((r) => r.listened_ms)).toEqual([8_000, 12_000]); // the same play, updated (2s + 6s, then + 4s)
    expect(new Set(reports.map((r) => r.client_id)).size).toBe(1);
  });
});

describe('where a play came from', () => {
  it.each([
    ['/', 'home'],
    ['', 'home'],
    ['/charts', 'charts'],
    ['/search?q=lofi', 'search'],
    ['/library#likes', 'library'],
    ['/playlist/pl_abc', 'playlist'],
    ['/track/p0123456789abcdef', 'related'],
    ['/artist/q1', 'artist'],
    ['/genre/jazz', 'genre'],
    ['/somewhere-else', 'player'],
    [undefined, 'home'],
  ])('%s → %s', (href, code) => {
    expect(contextCode(href)).toBe(code);
    expect(code).toMatch(/^[a-z0-9:_-]{1,24}$/); // what the server accepts
  });
});
