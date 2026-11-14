import { describe, expect, it } from 'vitest';
import { FLAG, modalDepthOf, structureModalHistory, type HistoryLike } from '../src/modals/history';

/** A browser history in a bag: enough to watch what the structuring does to the stack. */
class FakeHistory implements HistoryLike {
  entries: { state: unknown; url: string }[];
  index: number;
  constructor(url: string, state: unknown = null) {
    this.entries = [{ state, url }];
    this.index = 0;
  }
  get state() {
    return this.entries[this.index]!.state;
  }
  replaceState(data: unknown, _t: string, url?: string | null) {
    this.entries[this.index] = { state: data, url: url ?? this.entries[this.index]!.url };
  }
  pushState(data: unknown, _t: string, url?: string | null) {
    this.entries.splice(this.index + 1);
    this.entries.push({ state: data, url: url ?? this.entries[this.index]!.url });
    this.index += 1;
  }
  urls() {
    return this.entries.map((e) => e.url);
  }
  back() {
    this.index = Math.max(0, this.index - 1);
  }
}

const split = (url: string) => {
  const u = new URL(url, 'https://app.test');
  return { pathname: u.pathname, search: u.search, hash: u.hash };
};
let n = 0;
const key = () => `k${(n += 1)}`;

describe('landing on a modal link', () => {
  it('puts the page underneath and the modals on top, so Back closes them one by one', () => {
    const h = new FakeHistory('/library?tab=likes&modal=player&modal=queue');
    expect(structureModalHistory(h, split(h.entries[0]!.url), key)).toBe('synthesized');
    expect(h.urls()).toEqual(['/library?tab=likes', '/library?tab=likes&modal=player', '/library?tab=likes&modal=player&modal=queue']);
    expect(h.index).toBe(2);
    // Back closes the queue, then the player. A third Back would leave the app, as it should.
    h.back();
    expect(h.urls()[h.index]).toBe('/library?tab=likes&modal=player');
    h.back();
    expect(h.urls()[h.index]).toBe('/library?tab=likes');
  });

  it('flags every pushed entry with how many modals it holds, and the page entry with none', () => {
    const h = new FakeHistory('/?modal=search');
    structureModalHistory(h, split('/?modal=search'), key);
    expect(modalDepthOf(h.entries[0]!.state)).toBe(0);
    expect(modalDepthOf(h.entries[1]!.state)).toBe(1);
  });

  it('keeps the router bookkeeping consistent: idx counts up from the landing entry', () => {
    const h = new FakeHistory('/a?modal=queue&modal=player', { usr: null, key: 'landing', idx: 4 });
    structureModalHistory(h, split('/a?modal=queue&modal=player'), key);
    expect(h.entries.map((e) => (e.state as { idx: number }).idx)).toEqual([4, 5, 6]);
    expect((h.entries[0]!.state as { key: string }).key).toBe('landing');
  });

  it('preserves the hash and unrelated parameters', () => {
    const h = new FakeHistory('/track/p1?x=1&modal=lyrics#top');
    structureModalHistory(h, split('/track/p1?x=1&modal=lyrics#top'), key);
    expect(h.urls()).toEqual(['/track/p1?x=1#top', '/track/p1?x=1&modal=lyrics#top']);
  });

  it('leaves an entry alone when the app created it (a refresh must not rebuild the stack)', () => {
    const h = new FakeHistory('/library?modal=queue', { usr: { [FLAG]: 1 }, key: 'x', idx: 3 });
    expect(structureModalHistory(h, split('/library?modal=queue'), key)).toBe('none');
    expect(h.entries).toHaveLength(1);
    expect(h.index).toBe(0);
  });

  it('does nothing for an ordinary page', () => {
    const h = new FakeHistory('/search?q=lofi');
    expect(structureModalHistory(h, split('/search?q=lofi'), key)).toBe('none');
    expect(h.entries).toHaveLength(1);
  });

  it('falls back to the plain page when every modal in the link is invalid, with no extra entries', () => {
    const h = new FakeHistory('/library?modal=bogus&modal=track');
    expect(structureModalHistory(h, split('/library?modal=bogus&modal=track'), key)).toBe('tidied');
    expect(h.urls()).toEqual(['/library']);
  });

  it('keeps the valid modals and drops the invalid ones around them', () => {
    const h = new FakeHistory('/library?modal=bogus&modal=queue');
    structureModalHistory(h, split('/library?modal=bogus&modal=queue'), key);
    expect(h.urls()).toEqual(['/library', '/library?modal=queue']);
  });

  it('never creates a loop: running it twice on the result changes nothing', () => {
    const h = new FakeHistory('/library?modal=player');
    structureModalHistory(h, split('/library?modal=player'), key);
    const before = h.urls();
    const top = split(h.entries[h.index]!.url);
    expect(structureModalHistory(h, top, key)).toBe('none');
    expect(h.urls()).toEqual(before);
  });
});

describe('modalDepthOf', () => {
  it.each([null, undefined, 'x', 3, {}, { usr: null }, { usr: {} }, { usr: { [FLAG]: 0 } }, { usr: { [FLAG]: 'a' } }])('is 0 for %j', (state) => {
    expect(modalDepthOf(state)).toBe(0);
  });
  it('reads the flag the app sets', () => {
    expect(modalDepthOf({ usr: { [FLAG]: 2 }, key: 'k', idx: 1 })).toBe(2);
  });
});
