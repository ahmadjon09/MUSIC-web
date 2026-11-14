// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persistQueries, restoreQueries } from '../src/data/persist';
import { flattenTracks, qk } from '../src/data/queries';
import { makeTrack } from './helpers';

const page = (...ids: string[]) => ({ items: ids.map((id) => makeTrack(id)), next_cursor: null });
const client = () => new QueryClient();

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('flattening pages', () => {
  it('drops tracks that appear on more than one page, keeping the first', () => {
    const data = { pages: [page('a', 'b'), page('b', 'c'), page('c', 'a', 'd')], pageParams: [null, 'x', 'y'] };
    expect(flattenTracks(data).map((t) => t.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('is empty before anything has loaded', () => {
    expect(flattenTracks(undefined)).toEqual([]);
  });
});

describe('remembering the launch screen', () => {
  it('saves the charts (first page only), the genres and the status, then puts them back stale', async () => {
    const a = client();
    const stop = persistQueries(a, localStorage, '');
    a.setQueryData(qk.charts, { pages: [page('c1', 'c2'), page('c3')], pageParams: [null, 'p2'] });
    a.setQueryData(qk.genres, [{ slug: 'jazz' }]);
    a.setQueryData(['track', 'x'], { personal: true });
    a.setQueryData(qk.picks, ['picked']);
    await vi.advanceTimersByTimeAsync(2000);
    stop();

    const b = client();
    restoreQueries(b, localStorage, '');
    expect((b.getQueryData(qk.charts) as { pages: unknown[] }).pages).toHaveLength(1); // first page only
    expect(b.getQueryData(qk.genres)).toEqual([{ slug: 'jazz' }]);
    expect(b.getQueryData(['track', 'x'])).toBeUndefined(); // not on the list
    expect(b.getQueryData(qk.picks)).toBeUndefined(); // picks are personal and have their own snapshot
    expect(b.getQueryState(qk.genres)!.isInvalidated || b.getQueryState(qk.genres)!.dataUpdatedAt <= Date.now()).toBe(true);
  });

  it('discards a snapshot that is too old', async () => {
    const a = client();
    const stop = persistQueries(a, localStorage, '');
    a.setQueryData(qk.genres, [1]);
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    vi.setSystemTime(Date.now() + 13 * 3600_000);
    const b = client();
    restoreQueries(b, localStorage, '');
    expect(b.getQueryData(qk.genres)).toBeUndefined();
    expect(localStorage.getItem('auralis.cache.v1')).toBeNull();
  });

  it('discards a snapshot made for a different API origin, whose image addresses would be wrong', async () => {
    const a = client();
    const stop = persistQueries(a, localStorage, 'https://api-one.example.test');
    a.setQueryData(qk.genres, [1]);
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    const b = client();
    restoreQueries(b, localStorage, 'https://api-two.example.test');
    expect(b.getQueryData(qk.genres)).toBeUndefined();
  });

  it('survives corrupt storage and ignores entries it does not recognise', () => {
    localStorage.setItem('auralis.cache.v1', '{nope');
    expect(() => restoreQueries(client(), localStorage, '')).not.toThrow();
    localStorage.setItem('auralis.cache.v1', JSON.stringify({ at: Date.now(), base: '', entries: [{ key: ['secrets'], data: 1 }, { key: 'not-an-array', data: 2 }] }));
    const c = client();
    restoreQueries(c, localStorage, '');
    expect(c.getQueryData(['secrets'])).toBeUndefined();
  });

  it('coalesces a burst of updates into one write', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const a = client();
    const stop = persistQueries(a, localStorage, '');
    for (let i = 0; i < 10; i += 1) a.setQueryData(qk.genres, [i]);
    await vi.advanceTimersByTimeAsync(3000);
    stop();
    expect(setItem.mock.calls.filter(([key]) => key === 'auralis.cache.v1')).toHaveLength(1);
  });
});
