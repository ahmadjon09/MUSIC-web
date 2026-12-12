import { syncGuard } from './syncGuard';
import { usePlayer } from '../stores/player';
import { api } from './api';
import { useAccount } from '../stores/account';
import { useLibrary } from '../stores/library';
import { usePrefs } from '../stores/prefs';
import { useTheme } from '../theme';
import { useLocale } from './i18n';
import { sanitizeTrack } from './sanitize';
import type { PlaylistLocal, Track } from './types';

export type Documents = Record<string, { value: unknown; revision: number }>;
const searchKey = (q: string) => [...q].reduce((hash, ch) => Math.imul(hash ^ ch.codePointAt(0)!, 16777619), 2166136261) >>> 0;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function snapshot(): Record<string, unknown> {
  const library = useLibrary.getState();
  const result: Record<string, unknown> = {
    'preference:sort': usePrefs.getState().librarySort,
    'preference:quality': usePrefs.getState().highQuality,
    'preference:theme': useTheme.getState().choice,
    'preference:language': useLocale.getState().language,
  };
  const player = usePlayer.getState();
  for (const key of ['volume', 'muted', 'repeat', 'shuffle', 'rate', 'autoplay'] as const) result[`preference:${key}`] = player[key];
  for (const q of library.searches) result[`search:${searchKey(q)}`] = q;
  for (const playlist of library.playlists) result[`playlist:${playlist.id}`] = playlist;
  for (const [id, track] of Object.entries(library.liked)) result[`like:${id}`] = { track, at: library.likedAt[id] ?? Date.now() };
  for (const entry of library.history) result[`history:${entry.id}`] = entry;
  for (const [id, track] of Object.entries(library.tracks)) result[`track:${id}`] = track;
  for (const genre of useLocale.getState().interests) result[`interest:${genre}`] = true;
  return result;
}

function apply(documents: Documents): void {
  const state = useLibrary.getState();
  const playlists = new Map(state.playlists.map((p) => [p.id, p]));
  const liked = { ...state.liked };
  const likedAt = { ...state.likedAt };
  const tracks = { ...state.tracks };
  const history = new Map(state.history.map((entry) => [entry.id, entry]));
  const searches = new Set(state.searches);
  const interests = new Set(useLocale.getState().interests);
  for (const [key, { value }] of Object.entries(documents)) {
    const [kind, id] = key.split(':') as [string, string];
    if (kind === 'playlist') {
      if (value === null) playlists.delete(id);
      else {
        const p = value as PlaylistLocal;
        if (p?.id === id && typeof p.name === 'string' && Array.isArray(p.trackIds)) playlists.set(id, p);
      }
    } else if (kind === 'track') {
      if (value === null) { delete tracks[id]; continue; }
      const track = sanitizeTrack(value);
      if (track) tracks[id] = track;
    } else if (kind === 'like') {
      const entry = value as { track?: Track; at?: number } | null;
      if (!entry) { delete liked[id]; delete likedAt[id]; }
      else {
        const track = sanitizeTrack(entry.track);
        if (track) { liked[id] = track; tracks[id] = track; likedAt[id] = entry.at ?? 0; }
      }
    } else if (kind === 'history') {
      if (value === null) history.delete(id);
      else if (typeof (value as { at?: unknown })?.at === 'number') history.set(id, value as { id: string; at: number });
    } else if (kind === 'search') {
      if (typeof value === 'string') searches.add(value);
      else for (const q of searches) if (String(searchKey(q)) === id) searches.delete(q);
    } else if (kind === 'interest') {
      if (value) interests.add(id); else interests.delete(id);
    } else if (key === 'preference:sort' && (value === 'recent' || value === 'title' || value === 'artist')) {
      usePrefs.getState().setLibrarySort(value);
    } else if (key === 'preference:quality' && typeof value === 'boolean') {
      usePrefs.getState().setHighQuality(value);
    } else if (key === 'preference:theme' && (value === 'light' || value === 'dark' || value === 'system')) {
      useTheme.getState().setChoice(value);
    } else if (key === 'preference:volume' && typeof value === 'number' && Number.isFinite(value)) {
      usePlayer.getState().setVolume(value);
    } else if (key === 'preference:rate' && typeof value === 'number' && [0.75, 1, 1.25, 1.5, 2].includes(value)) {
      usePlayer.getState().setRate(value);
    } else if (key === 'preference:autoplay' && typeof value === 'boolean') {
      usePlayer.getState().setAutoplay(value);
    } else if (key === 'preference:muted' && typeof value === 'boolean' && usePlayer.getState().muted !== value) {
      usePlayer.getState().toggleMute();
    } else if (key === 'preference:shuffle' && typeof value === 'boolean' && usePlayer.getState().shuffle !== value) {
      usePlayer.getState().toggleShuffle();
    } else if (key === 'preference:repeat' && (value === 'one' || value === 'all' || value === 'off')) {
      usePlayer.setState({ repeat: value });
    } else if (key === 'preference:language' && (value === 'en' || value === 'ru' || value === 'uz')) {
      useLocale.getState().setLanguage(value);
    }
  }
  useLocale.getState().setInterests([...interests]);
  useLibrary.setState({ searches: [...searches].slice(0, 20), playlists: [...playlists.values()], liked, likedAt, tracks, history: [...history.values()].sort((a, b) => b.at - a.at).slice(0, 200) });
  useLibrary.getState().persist();
}

/** Writes are debounced; account changes are read while the app is visible. */
export function initAccountSync(): () => void {
  let owner = '';
  let generation = 0;
  let applying = false;
  let running = false;
  let ready = false;
  let documents: Documents = {};
  let dirty: Record<string, unknown> = {};
  let previous = snapshot();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    if (!owner) return;
    try { localStorage.setItem(`auralis.sync.${owner}`, JSON.stringify({ documents, dirty })); } catch { /* Memory still works. */ }
  };
  const capture = () => {
    if (applying || !owner) return;
    if (syncGuard.localOnly) { previous = snapshot(); return; }
    const next = snapshot();
    for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
      if (!same(previous[key], next[key])) dirty[key] = next[key] ?? null;
    }
    previous = next;
    save();
    clearTimeout(timer);
    timer = setTimeout(() => void sync(), 500);
  };
  async function sync() {
    if (!owner || !ready || running || document.visibilityState === 'hidden') return;
    running = true;
    const current = generation;
    try {
      const sent = { ...dirty };
      const remote = Object.keys(sent).length
        ? await api.patchState(Object.fromEntries(Object.entries(sent).slice(0, 100).map(([key, value]) => [key, { value, revision: documents[key]?.revision ?? 0 }])))
        : { ...documents, ...await api.accountState(Object.values(documents).reduce((sum, entry) => sum + entry.revision, 0)) };
      if (current !== generation) return;
      for (const [key, value] of Object.entries(sent).slice(0, 100)) {
        // A conflicting update stays pending and retries against the new revision.
        if (same(remote[key]?.value, value) && same(dirty[key], value)) delete dirty[key];
      }
      const changed = !same(documents, remote);
      if (!changed && !Object.keys(dirty).length) return;
      documents = remote;
      syncGuard.tombstones = new Set(Object.entries(remote).filter(([, entry]) => entry.value === null).map(([key]) => key));
      const safe = Object.fromEntries(Object.entries(remote).filter(([key]) => !(key in dirty)));
      applying = true;
      try { apply(safe); previous = snapshot(); } finally { applying = false; }
      save();
    } catch { /* Keep the persisted outbox for the next connection. */ }
    finally {
      if (current !== generation) return;
      running = false;
      if (Object.keys(dirty).length) { clearTimeout(timer); timer = setTimeout(() => void sync(), 5000); }
    }
  }
  const accountChanged = () => {
    const next = useAccount.getState().user?.id ?? '';
    if (next === owner) return;
    owner = next;
    const current = ++generation;
    ready = false;
    running = false;
    clearTimeout(timer);
    documents = {};
    syncGuard.tombstones.clear();
    dirty = {};
    previous = snapshot();
    if (owner) {
      try {
        const stored = JSON.parse(localStorage.getItem(`auralis.sync.${owner}`) ?? 'null') as { documents: Documents; dirty: Record<string, unknown> } | null;
        if (stored && stored.documents && stored.dirty && typeof stored.documents === 'object' && typeof stored.dirty === 'object' && !Array.isArray(stored.documents) && !Array.isArray(stored.dirty)) {
          documents = stored.documents; dirty = stored.dirty;
        }
      } catch { /* First sync. */ }
      const initial = snapshot();
      const bootstrap = async () => {
        try {
          const remote = await api.accountState();
          if (current !== generation) return;
          for (const [key, value] of Object.entries(initial)) if (!(key in remote) && !(key in dirty)) dirty[key] = value;
          documents = remote;
          syncGuard.tombstones = new Set(Object.entries(remote).filter(([, entry]) => entry.value === null).map(([key]) => key));
          applying = true;
          try {
            apply(Object.fromEntries(Object.entries(remote).filter(([key]) => !(key in dirty))));
            previous = snapshot();
          } finally { applying = false; }
          ready = true;
          save();
          void sync();
        } catch {
          if (current !== generation) return;
          // Retry the initial read before sending any writes.
          timer = setTimeout(() => { syncGuard.ready = bootstrap(); }, 5000);
        }
      };
      syncGuard.ready = bootstrap();
    }
  };
  const stops = [useLibrary.subscribe(capture), usePrefs.subscribe(capture), useTheme.subscribe(capture), useLocale.subscribe(capture), usePlayer.subscribe((s, p) => { if (s.volume !== p.volume || s.muted !== p.muted || s.rate !== p.rate || s.repeat !== p.repeat || s.shuffle !== p.shuffle || s.autoplay !== p.autoplay) capture(); }), useAccount.subscribe(accountChanged)];
  accountChanged();
  const interval = setInterval(() => void sync(), 2000);
  const wake = () => void sync();
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  return () => { generation++; stops.forEach((stop) => stop()); clearInterval(interval); clearTimeout(timer); window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', wake); };
}
