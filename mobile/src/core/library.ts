import { isId, isTrack, isPlaylist, type AccountEvent, type AccountLibrary, type PlaylistLocal, type Track } from './model';

export type Doc = { value: unknown; revision: number; pending?: 'local' | 'guest' };
export type Documents = Record<string, Doc>;
export type Snapshot = { docs: Documents; events: AccountEvent[]; version?: number };
export type Changes = Record<string, unknown>;
export type Saved = { track: Track; key: string; bytes: number; at: number };
export type Downloads = Record<string, Saved>;
export const empty = (): Snapshot => ({ docs: {}, events: [] });

// Same keys as the browser. Only an explicit deletion makes a cloud tombstone.
export const searchKey = (q: string) => 'search:' + ([...q].reduce((hash, ch) =>
  Math.imul(hash ^ ch.codePointAt(0)!, 16777619), 2166136261) >>> 0);

export function viewOf(docs: Documents) {
  const tracks: Record<string, Track> = {};
  const likes: Record<string, number> = {};
  const history: Record<string, number> = {};
  const playlists: PlaylistLocal[] = [];
  const searches: string[] = [];
  for (const [key, { value }] of Object.entries(docs)) {
    if (value == null) continue;
    const [kind, id] = key.split(':');
    if (kind === 'playlist' && isPlaylist(value) && value.id === id) playlists.push(value);
    if (kind === 'search' && typeof value === 'string' && value.length <= 120) searches.push(value);
    if (!isId(id)) continue;
    if (kind === 'track' && isTrack(value) && value.id === id) tracks[id] = value;
    const { at, track } = value as { at: number; track?: Track };
    if (kind === 'like' && Number.isFinite(at)) {
      likes[id] = at;
      if (isTrack(track) && track.id === id) tracks[id] = track;
    }
    if (kind === 'history' && Number.isFinite(at)) history[id] = at;
  }
  const newest = (times: Record<string, number>) => Object.keys(times)
    .sort((a, b) => times[b] - times[a]).map(id => tracks[id]).filter(Boolean);
  return {
    tracks, likes, liked: newest(likes), recent: newest(history).slice(0, 200),
    playlists: playlists.sort((a, b) => b.updatedAt - a.updatedAt),
    searches: searches.reverse().slice(0, 20),
  };
}

export function edit(state: Snapshot, changes: Changes, event?: AccountEvent): Snapshot {
  const docs = { ...state.docs };
  for (const [key, value] of Object.entries(changes)) {
    const prior = docs[key];
    if (key.startsWith('search:')) delete docs[key];
    docs[key] = { value, revision: prior?.revision ?? 0, pending: 'local' };
  }
  let events = state.events;
  if (event) {
    if (event.type === 'play') {
      events = events.filter(item => item.type !== 'play' || item.client_id !== event.client_id);
    }
    events = [...events.slice(-499), event];
  }
  return { ...state, docs, events };
}

/** Guest additions can fill a gap, but must not undo a removal made on another device. */
export function importGuest(account: Snapshot, guest: Snapshot): Snapshot {
  const docs = { ...account.docs };
  for (const [key, { value }] of Object.entries(guest.docs)) {
    if (value != null && !docs[key]) docs[key] = { value, revision: 0, pending: 'guest' };
  }
  return { ...account, docs, version: undefined };
}

export function patchFor(state: Snapshot): Documents {
  const changes: Documents = {};
  let size = 0;
  let count = 0;
  for (const [key, { revision, value, pending }] of Object.entries(state.docs)) {
    if (!pending) continue;
    // Leave space under the server's 2 MB limit, including non-ASCII text.
    const length = JSON.stringify(value).length;
    if (count > 0 && size + length > 600_000) break;
    changes[key] = { revision, value };
    size += length;
    if (++count === 100) break;
  }
  return changes;
}

/** Apply the reply to *today's* snapshot, not the copy sent before the request. */
export function reconcile(state: Snapshot, remote: Documents, sent: Documents = {}): Snapshot {
  const entries = Object.entries(remote);
  if (!entries.length) return state;
  let version = 0;
  const docs = { ...state.docs };
  for (const [key, { value, revision }] of entries) {
    if (!Number.isSafeInteger(revision) || revision < 1) continue;
    version += revision;
    if (!/^(like|track|history|playlist|search):[\w-]{1,100}$/.test(key)) continue;
    const local = docs[key];
    if (local?.pending === 'local') {
      const acknowledged = sent[key]?.value === local.value && JSON.stringify(value) === JSON.stringify(local.value);
      if (!acknowledged) {
        docs[key] = { ...local, revision };
        continue;
      }
    }
    docs[key] = { revision, value };
  }
  return { ...state, docs, version };
}

/** Older accounts can have event rows without corresponding documents. */
export function fromEvents(state: Snapshot, library: AccountLibrary) {
  const docs = { ...state.docs };
  for (const kind of ['likes', 'history'] as const) {
    for (const { id, at } of library[kind]) {
      if (!isId(id)) continue;
      const key = `${kind === 'likes' ? 'like' : kind}:${id}`;
      docs[key] ??= { revision: 0, value: { id, at: at < 1e11 ? at * 1000 : at } };
    }
  }
  for (const { q } of library.searches) docs[searchKey(q)] ??= { revision: 0, value: q };
  return { ...state, docs };
}

export function missingTracks(docs: Documents, skipped: Set<string>) {
  const ids = new Set<string>();
  for (const [key, { value }] of Object.entries(docs)) {
    if (value == null) continue;
    const [kind, id] = key.split(':');
    if (kind === 'playlist' && isPlaylist(value)) value.trackIds.forEach(id => ids.add(id));
    if (kind === 'history' || kind === 'like') ids.add(id);
  }
  return [...ids].filter(id => isId(id) && !skipped.has(id) && !docs[`track:${id}`]
    && !isTrack((docs[`like:${id}`]?.value as {track?: Track})?.track)).slice(0, 60);
}
