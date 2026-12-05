// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { setAccountId } from '../src/lib/api';
import { outbox } from '../src/lib/outbox';
import { useLibrary } from '../src/stores/library';
import { makeTrack } from './helpers';

const lib = () => useLibrary.getState();

beforeEach(() => {
  outbox.clear();
  setAccountId(null);
  lib().wipe();
  localStorage.clear();
});

describe('likes', () => {
  it('lists the newest like first, for ids of any shape (the old sort turned non-numeric ids into NaN)', () => {
    const now = Date.now();
    const a = makeTrack('p0000000000000001');
    const b = makeTrack('q0000000000000002');
    const c = makeTrack('7003');
    lib().toggleLike(a);
    lib().toggleLike(b);
    lib().toggleLike(c);
    // spread the times so the order is unambiguous
    useLibrary.setState({ likedAt: { [a.id]: now - 3000, [b.id]: now - 2000, [c.id]: now - 1000 } });
    expect(lib().likesList().map((t) => t.id)).toEqual(['7003', 'q0000000000000002', 'p0000000000000001']);
  });

  it('puts likes saved before times were recorded after the dated ones, newest saved first', () => {
    useLibrary.setState({
      liked: { x1: makeTrack('x1'), x2: makeTrack('x2'), dated: makeTrack('dated') },
      likedAt: { dated: 5 },
    });
    expect(lib().likesList().map((t) => t.id)).toEqual(['dated', 'x2', 'x1']);
  });

  it('toggles, and reports the new state', () => {
    const t = makeTrack('a1');
    expect(lib().toggleLike(t)).toBe(true);
    expect(lib().isLiked('a1')).toBe(true);
    expect(lib().toggleLike(t)).toBe(false);
    expect(lib().isLiked('a1')).toBe(false);
    expect(lib().likedAt.a1).toBeUndefined();
  });

  it('queues a like for the account only when someone is signed in', () => {
    lib().toggleLike(makeTrack('anon'));
    expect(outbox.size).toBe(0);
    setAccountId('u1');
    outbox.restore();
    lib().toggleLike(makeTrack('mine'));
    lib().toggleLike(makeTrack('mine'));
    expect(outbox.pending().map((e) => e.type)).toEqual(['like', 'unlike']);
  });
});

describe('restoring from storage', () => {
  it('drops foreign image addresses that an older version saved', () => {
    const old = makeTrack('p0123456789abcdef', { artwork: { small: 'https://cdn.example.test/a.jpg', medium: '/api/v1/art/x?s=md', large: null, crop: null } });
    localStorage.setItem('auralis.library.v1', JSON.stringify({ liked: [old], tracks: { [old.id]: old }, playlists: [], history: [] }));
    useLibrary.setState({ hydrated: false }); // as on a fresh page load
    lib().hydrate();
    expect(lib().liked[old.id]!.artwork.small).toBeNull();
    expect(lib().liked[old.id]!.artwork.medium).toBe('/api/v1/art/x?s=md');
    expect(JSON.stringify(lib())).not.toContain('cdn.example.test');
  });

  it('keeps an uploaded https cover and an on-device data cover, but not a script URL', () => {
    const playlist = (id: string, cover: string) => ({ id, name: 'A', trackIds: [], createdAt: 1, updatedAt: 1, cover });
    localStorage.setItem('auralis.library.v1', JSON.stringify({
      playlists: [
        playlist('pl_data', 'data:image/jpeg;base64,/9j/4AAQ'),
        playlist('pl_hosted', 'https://i.ibb.co/abc/cover.jpg'),
        playlist('pl_script', 'javascript:alert(1)'),
      ],
    }));
    useLibrary.setState({ hydrated: false });
    lib().hydrate();
    const covers = Object.fromEntries(lib().playlists.map((p) => [p.id, p.cover]));
    expect(covers.pl_data).toBe('data:image/jpeg;base64,/9j/4AAQ');
    expect(covers.pl_hosted).toBe('https://i.ibb.co/abc/cover.jpg');
    expect(covers.pl_script).toBeUndefined();
  });

  it('survives corrupt and partial data', () => {
    localStorage.setItem('auralis.library.v1', '{nope');
    useLibrary.setState({ hydrated: false });
    expect(() => lib().hydrate()).not.toThrow();
    expect(lib().hydrated).toBe(true);
    useLibrary.setState({ hydrated: false });
    localStorage.setItem('auralis.library.v1', JSON.stringify({ liked: 'x', playlists: [null, { id: 3 }, { id: 'pl_a', name: 'A', trackIds: ['a'], createdAt: 1, updatedAt: 1 }], history: [{ id: 'a' }, { id: 'b', at: 5 }], searches: [1, 'ok'] }));
    lib().hydrate();
    expect(lib().playlists.map((p) => p.id)).toEqual(['pl_a']);
    expect(lib().history).toEqual([{ id: 'b', at: 5 }]);
    expect(lib().searches).toEqual(['ok']);
  });
});

describe('playlists', () => {
  it('creates one, optionally starting it with a track, and names it sensibly', () => {
    const t = makeTrack('a1');
    const named = lib().createPlaylist('  Road trip  ', t);
    expect(named.name).toBe('Road trip');
    expect(named.trackIds).toEqual(['a1']);
    expect(lib().tracks.a1).toBeDefined();
    expect(lib().createPlaylist('   ').name).toBe('New playlist');
    expect(lib().createPlaylist('x'.repeat(200)).name).toHaveLength(60);
  });

  it('does not add the same track twice, and reorders within bounds only', () => {
    const p = lib().createPlaylist('Mix');
    const [a, b, c] = [makeTrack('a'), makeTrack('b'), makeTrack('c')] as const;
    for (const t of [a, b, c, a]) lib().addToPlaylist(p.id, t);
    const ids = () => lib().playlists.find((x) => x.id === p.id)!.trackIds;
    expect(ids()).toEqual(['a', 'b', 'c']);
    lib().reorderPlaylist(p.id, 0, 2);
    expect(ids()).toEqual(['b', 'c', 'a']);
    lib().reorderPlaylist(p.id, 0, 9);
    lib().reorderPlaylist(p.id, -1, 1);
    expect(ids()).toEqual(['b', 'c', 'a']);
    lib().removeFromPlaylist(p.id, 'c');
    expect(ids()).toEqual(['b', 'a']);
  });

  it('renames and deletes', () => {
    const p = lib().createPlaylist('Old');
    lib().renamePlaylist(p.id, 'New');
    expect(lib().playlists[0]!.name).toBe('New');
    lib().renamePlaylist(p.id, '   ');
    expect(lib().playlists[0]!.name).toBe('New'); // a blank name is ignored
    lib().deletePlaylist(p.id);
    expect(lib().playlists).toEqual([]);
  });
});

describe('history and searches', () => {
  it('moves a replayed track to the top instead of listing it twice', () => {
    lib().recordPlay(makeTrack('a'));
    lib().recordPlay(makeTrack('b'));
    lib().recordPlay(makeTrack('a'));
    expect(lib().history.map((h) => h.id)).toEqual(['a', 'b']);
    expect(lib().historyList().map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('keeps recent searches tidy, newest first, without case-only duplicates', () => {
    for (const q of ['lofi', ' Chill   Vibes ', 'LOFI', 'x']) lib().recordSearch(q);
    expect(lib().searches).toEqual(['LOFI', 'Chill Vibes']);
    for (let i = 0; i < 40; i += 1) lib().recordSearch(`query ${i}`);
    expect(lib().searches).toHaveLength(20);
  });

  it('queues a search for the account when signed in', () => {
    setAccountId('u1');
    outbox.restore();
    lib().recordSearch('house');
    expect(outbox.pending()).toMatchObject([{ type: 'search', q: 'house' }]);
  });
});

describe('merging an account into this browser', () => {
  it('adds what the account has, keeps what is local, and takes the latest time per track', () => {
    const local = makeTrack('local');
    lib().toggleLike(local);
    const before = lib().likedAt.local;
    lib().recordPlay(makeTrack('both'));
    const localAt = lib().history[0]!.at;
    lib().adopt({
      likes: [
        { track: makeTrack('remote'), at: 1_700_000_000_000 },
        { track: local, at: 5 },
      ],
      history: [
        { track: makeTrack('both'), at: localAt + 10_000 },
        { track: makeTrack('elsewhere'), at: 1_700_000_000_000 },
      ],
      searches: ['from phone', 'lofi'],
    });
    expect(Object.keys(lib().liked).sort()).toEqual(['local', 'remote']);
    expect(lib().likedAt.local).toBe(before); // a local like keeps its own time
    expect(lib().likedAt.remote).toBe(1_700_000_000_000);
    expect(lib().history.find((h) => h.id === 'both')!.at).toBe(localAt + 10_000);
    expect(lib().history.map((h) => h.id)).toContain('elsewhere');
    expect(lib().searches).toEqual(expect.arrayContaining(['from phone', 'lofi']));
  });

  it('does not queue anything for the account: it came from there', () => {
    setAccountId('u1');
    outbox.restore();
    lib().adopt({ likes: [{ track: makeTrack('r'), at: 1 }], history: [], searches: ['q1'] });
    expect(outbox.size).toBe(0);
  });

  it('cleans foreign addresses out of tracks that come from anywhere', () => {
    lib().adopt({ likes: [{ track: makeTrack('r', { artwork: { small: 'https://cdn.example.test/x.jpg', medium: null, large: null, crop: null } }), at: 1 }], history: [], searches: [] });
    expect(lib().liked.r!.artwork.small).toBeNull();
  });

  it('describes the library as ids and times for a first sync', () => {
    lib().toggleLike(makeTrack('a'));
    lib().recordPlay(makeTrack('b'));
    lib().recordSearch('jazz');
    const snap = lib().snapshot();
    expect(snap.likes).toEqual([{ id: 'a', at: expect.any(Number) }]);
    expect(snap.history).toEqual([{ id: 'b', at: expect.any(Number) }]);
    expect(snap.searches).toEqual(['jazz']);
    expect(JSON.stringify(snap)).not.toContain('title'); // ids and times only, never track objects
  });
});

describe('export and import', () => {
  it('round-trips a library and reports real counts (the old import counted tracks, not likes)', () => {
    lib().toggleLike(makeTrack('a'));
    lib().toggleLike(makeTrack('b'));
    lib().createPlaylist('Mix', makeTrack('a'));
    lib().recordPlay(makeTrack('c'));
    const json = lib().exportJson();
    lib().wipe();
    const result = lib().importJson(json);
    expect(result).toEqual({ likes: 2, playlists: 1, history: 1 });
    expect(Object.keys(lib().liked).sort()).toEqual(['a', 'b']);
    expect(lib().playlists).toHaveLength(1);
  });

  it('refuses a file that is not a library export', () => {
    expect(() => lib().importJson(JSON.stringify({ format: 'something-else' }))).toThrow('not an Auralis library export');
    expect(() => lib().importJson('{broken')).toThrow();
  });

  it('cleans foreign addresses out of imported tracks', () => {
    const dirty = makeTrack('d', { artwork: { small: 'https://cdn.example.test/x.jpg', medium: null, large: null, crop: null } });
    lib().importJson(JSON.stringify({ format: 'auralis-library', liked: [dirty], tracks: { d: dirty } }));
    expect(lib().liked.d!.artwork.small).toBeNull();
  });
});

describe('wiping this device', () => {
  it('forgets everything, in memory and in storage', () => {
    lib().toggleLike(makeTrack('a'));
    lib().createPlaylist('Mix');
    lib().wipe();
    expect(lib().liked).toEqual({});
    expect(lib().playlists).toEqual([]);
    expect(localStorage.getItem('auralis.library.v1')).toBeNull();
  });
});
