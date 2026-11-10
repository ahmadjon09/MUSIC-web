import { afterEach, describe, expect, it, vi } from 'vitest';
import { LISTENING_TTL, listeningSnapshot } from '../src/lib/listening-cache';
afterEach(() => { vi.useRealTimers(); });
describe('eight-hour snapshots', () => {
  it('deduplicates and keeps picks until expiry', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => ['first']);
    await Promise.all([listeningSnapshot('stable', load), listeningSnapshot('stable', load)]);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LISTENING_TTL - 1);
    expect(await listeningSnapshot('stable', async () => ['new'])).toEqual(['first']);
    vi.advanceTimersByTime(1);
    expect(await listeningSnapshot('stable', async () => ['new'])).toEqual(['new']);
  });
  it('retains picks on failure and allows manual refresh', async () => {
    await listeningSnapshot('manual', async () => ['a']);
    await expect(listeningSnapshot('manual', async () => { throw Error('offline'); }, true)).rejects.toThrow('offline');
    expect(await listeningSnapshot('manual', async () => ['b'])).toEqual(['a']);
    expect(await listeningSnapshot('manual', async () => ['b'], true)).toEqual(['b']);
  });
});
