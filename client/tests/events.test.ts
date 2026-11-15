import { describe, expect, it, vi } from 'vitest';
import { BATCH_SIZE, EventQueue, FLUSH_DELAY_MS, MAX_BACKOFF_MS, MAX_QUEUED, type StorageLike } from '../src/lib/events';
import type { AccountEvent } from '../src/lib/types';

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

/** A manual clock: timers fire only when the test says so. */
function harness(options: { uid?: string | null; storage?: MemoryStorage } = {}) {
  let uid: string | null = options.uid === undefined ? 'u1' : options.uid;
  const storage = options.storage ?? new MemoryStorage();
  const timers: { callback: () => void; ms: number; id: number }[] = [];
  let nextTimer = 1;
  const send = vi.fn(async (_events: AccountEvent[], _options: { keepalive: boolean }) => ({ skipped: 0 }));
  const queue = new EventQueue({
    send,
    accountId: () => uid,
    storage,
    setTimer: (callback, ms) => {
      const id = nextTimer++;
      timers.push({ callback, ms, id });
      return id;
    },
    clearTimer: (handle) => {
      const at = timers.findIndex((t) => t.id === handle);
      if (at >= 0) timers.splice(at, 1);
    },
  });
  queue.restore();
  return {
    queue,
    send,
    storage,
    timers,
    setUid: (value: string | null) => {
      uid = value;
    },
    fire: async () => {
      const due = timers.shift();
      due?.callback();
      await vi.waitFor(() => expect(queue['inFlight']).toBe(false));
    },
  };
}

const like = (id: string): AccountEvent => ({ type: 'like', track_id: id, at: 1_700_000_000_000 });
const play = (clientId: string, listened = 1000): AccountEvent => ({
  type: 'play',
  client_id: clientId,
  track_id: 'p0123456789abcdef',
  duration_ms: 200_000,
  listened_ms: listened,
  at: 1_700_000_000_000,
});

describe('who gets their events stored', () => {
  it('keeps nothing while nobody is signed in', () => {
    const h = harness({ uid: null });
    expect(h.queue.push(like('a'))).toBe(false);
    expect(h.queue.size).toBe(0);
    expect(h.timers).toHaveLength(0);
    expect(h.storage.data.size).toBe(0);
  });

  it('queues for a signed-in account and sends them together a few seconds later', async () => {
    const h = harness();
    h.queue.push(like('a'));
    h.queue.push(like('b'));
    h.queue.push(play('c1'));
    expect(h.timers).toHaveLength(1); // one timer for the whole burst
    expect(h.timers[0]?.ms).toBe(FLUSH_DELAY_MS);
    expect(h.send).not.toHaveBeenCalled();
    await h.fire();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]?.[0]).toHaveLength(3);
    expect(h.queue.size).toBe(0);
    expect(h.storage.data.size).toBe(0); // nothing left to remember
  });

  it('never mixes two people: another account taking over starts empty', () => {
    const h = harness();
    h.queue.push(like('mine'));
    h.setUid('u2');
    h.queue.push(like('theirs'));
    expect(h.queue.pending().map((e) => (e.type === 'like' ? e.track_id : ''))).toEqual(['theirs']);
  });
});

describe('plays are reported once, however often they are updated', () => {
  it('replaces an earlier report of the same play (a progress update)', () => {
    const h = harness();
    h.queue.push(play('same', 30_000));
    h.queue.push(play('other', 5_000));
    h.queue.push(play('same', 95_000));
    const plays = h.queue.pending().filter((e) => e.type === 'play');
    expect(plays).toHaveLength(2);
    expect(plays.find((e) => e.type === 'play' && e.client_id === 'same')).toMatchObject({ listened_ms: 95_000 });
  });

  it('does not lose an update that arrives while the older report is being sent', async () => {
    const h = harness();
    let release: () => void = () => undefined;
    h.send.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ skipped: 0 }); }));
    h.queue.push(play('long', 30_000));
    const flushing = h.queue.flush();
    h.queue.push(play('long', 60_000)); // replaces the entry that is mid-flight
    release();
    await flushing;
    // the 30 s report went out, and the newer 60 s report followed in the same pass
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.send.mock.calls[0]?.[0]).toMatchObject([{ listened_ms: 30_000 }]);
    expect(h.send.mock.calls[1]?.[0]).toMatchObject([{ listened_ms: 60_000 }]);
    expect(h.queue.size).toBe(0);
  });
});

describe('failure handling', () => {
  it('keeps events and backs off when the server cannot be reached', async () => {
    const h = harness();
    h.send.mockRejectedValue(Object.assign(new Error('offline'), { status: 0 }));
    h.queue.push(like('a'));
    await h.fire();
    expect(h.queue.size).toBe(1);
    expect(h.timers[0]?.ms).toBe(FLUSH_DELAY_MS); // first retry after the base delay
    h.queue['retryAt'] = 0; // this harness has no real clock: let the wait "elapse"
    await h.fire();
    expect(h.timers[0]?.ms).toBe(FLUSH_DELAY_MS * 2); // then twice as long
    expect(h.queue.size).toBe(1);
    expect(h.storage.data.size).toBe(1); // still safe on disk
  });

  it('caps the back-off at five minutes', async () => {
    const h = harness();
    h.send.mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
    h.queue.push(like('a'));
    for (let i = 0; i < 12; i += 1) {
      await h.fire();
      // the harness has no real clock: skip the wait so the next pass really sends
      h.queue['retryAt'] = 0;
    }
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]?.ms).toBe(MAX_BACKOFF_MS); // it grew to the ceiling and stopped there
  });

  it('honours Retry-After when the server asks for more time', async () => {
    const h = harness();
    h.send.mockRejectedValueOnce(Object.assign(new Error('slow down'), { status: 429, retryAfter: 120 }));
    h.queue.push(like('a'));
    await h.fire();
    expect(h.timers[0]?.ms).toBeGreaterThanOrEqual(120_000);
  });

  it('drops a batch the server will never accept instead of retrying forever', async () => {
    const h = harness();
    h.send.mockRejectedValueOnce(Object.assign(new Error('bad'), { status: 400 }));
    h.queue.push(like('poison'));
    await h.fire();
    expect(h.queue.size).toBe(0);
    h.queue.push(like('fine'));
    await h.fire();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.queue.size).toBe(0);
  });

  it('recovers: after a failure the same events go out and the back-off resets', async () => {
    const h = harness();
    h.send.mockRejectedValueOnce(Object.assign(new Error('blip'), { status: 502 }));
    h.queue.push(like('a'));
    await h.fire();
    expect(h.queue.size).toBe(1);
    h.queue['retryAt'] = 0;
    await h.fire();
    expect(h.queue.size).toBe(0);
    expect(h.queue['failures']).toBe(0);
  });

  it('does not retry while closing the page, and leaves the events on disk for next time', async () => {
    const h = harness();
    h.send.mockRejectedValue(Object.assign(new Error('gone'), { status: 0 }));
    h.queue.push(like('a'));
    await h.queue.flush({ keepalive: true, force: true });
    expect(h.send.mock.calls[0]?.[1]).toEqual({ keepalive: true });
    expect(h.queue.size).toBe(1);
    expect(h.storage.data.size).toBe(1);
  });
});

describe('batching and limits', () => {
  it('sends at most 100 events per request and keeps going until the queue is empty', async () => {
    const h = harness();
    for (let i = 0; i < 250; i += 1) h.queue.push(like(`t${i}`));
    await h.queue.flush({ force: true });
    expect(h.send.mock.calls.map((c) => c[0].length)).toEqual([BATCH_SIZE, BATCH_SIZE, 50]);
    expect(h.queue.size).toBe(0);
  });

  it('never grows past its ceiling when the server stays away', () => {
    const h = harness();
    for (let i = 0; i < MAX_QUEUED + 120; i += 1) h.queue.push(like(`t${i}`));
    expect(h.queue.size).toBe(MAX_QUEUED);
    // the oldest are the ones dropped
    const first = h.queue.pending()[0];
    expect(first?.type === 'like' && first.track_id).toBe('t120');
  });
});

describe('surviving a closed tab', () => {
  it('delivers on the next visit what was left unsent', async () => {
    const storage = new MemoryStorage();
    const first = harness({ storage });
    first.send.mockRejectedValue(Object.assign(new Error('offline'), { status: 0 }));
    first.queue.push(like('left-behind'));
    first.queue.push(play('c9', 42_000));
    await first.queue.flush({ force: true, keepalive: true });

    const second = harness({ storage });
    expect(second.queue.size).toBe(2);
    expect(second.timers).toHaveLength(1); // sends soon after load
    await second.fire();
    expect(second.send.mock.calls[0]?.[0]).toHaveLength(2);
    expect(second.queue.size).toBe(0);
  });

  it("drops another account's leftovers instead of delivering them", () => {
    const storage = new MemoryStorage();
    storage.setItem('auralis.events.v1', JSON.stringify({ uid: 'someone-else', events: [like('x')] }));
    const h = harness({ storage });
    expect(h.queue.size).toBe(0);
    expect(storage.data.size).toBe(0);
  });

  it('starts clean from corrupt storage', () => {
    const storage = new MemoryStorage();
    storage.setItem('auralis.events.v1', '{not json');
    const h = harness({ storage });
    expect(h.queue.size).toBe(0);
    expect(storage.data.size).toBe(0);
  });

  it('empties on sign-out and cancels the pending send', () => {
    const h = harness();
    h.queue.push(like('a'));
    h.queue.clear();
    expect(h.queue.size).toBe(0);
    expect(h.timers).toHaveLength(0);
    expect(h.storage.data.size).toBe(0);
  });

  it('sends nothing once signed out, even if a timer was already pending', async () => {
    const h = harness();
    h.queue.push(like('a'));
    h.setUid(null);
    await h.queue.flush({ force: true });
    expect(h.send).not.toHaveBeenCalled();
  });
});
