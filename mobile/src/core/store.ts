import { randomUUID } from 'expo-crypto';
import { create } from 'zustand';
import { api, ApiError } from './api';
import { cleanFiles, disk, exists, removeFile, vault } from './device';
import {
  edit, empty, importGuest, missingTracks, patchFor, searchKey, viewOf,
  type Changes, type Downloads, type Snapshot,
} from './library';
import {
  defaults, isOwner, type AccountEvent, type AccountUser, type AuthResponse, type PlaylistLocal,
  type Quality, type Settings, type Track,
} from './model';
import { reconcileFiles } from './offline';
import { syncAccount } from './sync';

type State = {
  ready: boolean;
  changing: boolean;
  auth: AuthResponse | null;
  snapshot: Snapshot;
  library: ReturnType<typeof viewOf>;
  downloads: Downloads;
  settings: Settings;
  online: boolean;
  unmetered: boolean;
  sync: 'idle' | 'syncing' | 'waiting';
  message: string;
};
export const useStore = create<State>(() => ({
  ready: false, changing: false, auth: null, snapshot: empty(), library: viewOf({}), downloads: {},
  settings: defaults, online: true, unmetered: false, sync: 'idle', message: '',
}));
const { getState: get, setState: set } = useStore;
const owner = (auth: AuthResponse | null) => auth?.user.id ?? 'guest';
const libraryKey = (auth: AuthResponse | null) => `library.${owner(auth)}`;
const downloadsKey = (auth: AuthResponse | null) => `saved.${owner(auth)}`;
const current = () => get().snapshot;
let toastTimer: ReturnType<typeof setTimeout>;
let timer: ReturnType<typeof setTimeout>;
let running: AbortController | undefined;
let initial = true;
let active = true;
let skipped = new Set<string>();
let writes = Promise.resolve();

export function notify(message: string) {
  clearTimeout(toastTimer);
  set({ message });
  toastTimer = setTimeout(() => set({ message: '' }), 3200);
}
function parse<T>(raw: string | null, fallback: T): T {
  try { return raw ? JSON.parse(raw) ?? fallback : fallback; } catch { return fallback; }
}
async function readLibrary(auth: AuthResponse | null) {
  const [local, index] = await Promise.all([disk.read(libraryKey(auth)), disk.read(downloadsKey(auth))]);
  const data = parse(local, empty());
  const snapshot = data.docs && Array.isArray(data.events) ? data : empty();
  const downloads = await reconcileFiles(parse<Downloads>(index, {}), exists);
  return { snapshot, downloads };
}
async function cleanOrphans() {
  const keep = new Set<string>();
  for (const key of await disk.keys()) {
    if (!key.startsWith('saved.')) continue;
    const index = parse<Downloads>(await disk.read(key), {});
    Object.values(index).forEach(entry => keep.add(entry.key));
  }
  await cleanFiles(keep);
}

export async function boot() {
  const [login, prefs] = await Promise.all([vault.read(), disk.read('settings')]);
  const auth = parse<AuthResponse | null>(login, null);
  if (auth && (!auth.token || !isOwner(auth.user?.id) || auth.user.id === 'guest')) throw new Error('invalid_account');
  const { snapshot, downloads } = await readLibrary(auth);
  await cleanOrphans().catch(() => undefined);
  set({ ready: true, auth, snapshot, downloads, library: viewOf(snapshot.docs), settings: parse(prefs, defaults) });
  void refresh();
}

function persist(key: string, value: unknown) {
  writes = writes.then(() => disk.write(key, JSON.stringify(value))).catch(() => notify('Could not save changes on this device.'));
}
export function settings(prefs: Partial<Settings>) {
  const updated = { ...get().settings, ...prefs };
  set({ settings: updated });
  persist('settings', updated);
}
export function quality(): Quality {
  const { settings: { quality }, unmetered } = get();
  return quality === 'auto' ? (unmetered ? 'high' : 'low') : quality;
}

function update(snapshot: Snapshot, user?: AccountUser) {
  const state = get();
  if (state.changing) return;
  const library = state.snapshot.docs === snapshot.docs ? state.library : viewOf(snapshot.docs);
  set({ snapshot, library });
  persist(libraryKey(state.auth), snapshot);
  if (user && state.auth?.user.id === user.id && JSON.stringify(user) !== JSON.stringify(state.auth.user)) {
    const auth = { ...state.auth, user };
    set({ auth });
    writes = writes.then(() => vault.write(JSON.stringify(auth))).catch(() => notify('Could not save changes on this device.'));
  }
}

function schedule(ms: number) {
  clearTimeout(timer);
  timer = setTimeout(() => void refresh(), ms);
}
export async function refresh() {
  const { auth, changing, online } = get();
  if (!auth || changing || !online || running || !active) return;
  const controller = new AbortController();
  running = controller;
  set({ sync: 'syncing' });
  let delay = 30_000;
  try {
    await syncAccount(api, { token: auth.token, signal: controller.signal, current, update, initial, skipped });
    if (controller.signal.aborted) return;
    initial = false;
    const state = current();
    if (Object.keys(patchFor(state)).length || state.events.length || missingTracks(state.docs, skipped).length) delay = 1200;
    set({ sync: 'idle' });
  } catch (e) {
    if (controller.signal.aborted) return;
    if (e instanceof ApiError && e.accountInvalid) {
      await changeAccount(null).catch(() => notify('Could not save changes on this device.'));
      notify('Please sign in again.');
      return;
    }
    set({ sync: 'waiting' });
    delay = 20_000;
  } finally {
    if (running === controller) {
      running = undefined;
      schedule(delay);
    }
  }
}
export function foreground(visible: boolean) {
  active = visible;
  if (active) void refresh();
  else clearTimeout(timer);
}
export function network(online: boolean, unmetered: boolean) {
  const wasOffline = !get().online;
  set({ online, unmetered });
  if (wasOffline && online) void refresh();
}

/** Stop the previous listener's work before loading any of the new listener's state. */
async function changeAccount(auth: AuthResponse | null, erase = false) {
  const prev = get();
  if (prev.changing) return;
  clearTimeout(timer);
  running?.abort();
  running = undefined;
  initial = true;
  skipped = new Set();
  set({ changing: true, message: '' });
  try {
    await writes;
    let { snapshot, downloads } = await readLibrary(auth);
    if (auth) {
      if (!prev.auth) {
        snapshot = importGuest(snapshot, prev.snapshot);
        downloads = { ...prev.downloads, ...downloads };
        await disk.write(libraryKey(auth), JSON.stringify(snapshot));
        await disk.write(downloadsKey(auth), JSON.stringify(downloads));
        await disk.remove(libraryKey(null));
        await disk.remove(downloadsKey(null));
      }
      await vault.write(JSON.stringify(auth));
    } else {
      await vault.clear();
      if (erase && prev.auth) {
        await Promise.allSettled([
          disk.remove(libraryKey(prev.auth)), disk.remove(downloadsKey(prev.auth)),
          ...Object.values(prev.downloads).map(entry => removeFile(entry.key)),
        ]);
      }
    }
    set({ auth, snapshot, downloads, library: viewOf(snapshot.docs), sync: 'idle' });
  } finally {
    set({ changing: false });
    void refresh();
  }
}

export async function signIn(email: string, password: string, registration?: { name: string; consent: boolean }) {
  const device = (await disk.read('device')) || randomUUID();
  await disk.write('device', device);
  const auth = await api.signIn(email, password, device, registration);
  await changeAccount(auth);
}
export async function signOut() {
  const auth = get().auth?.token;
  if (auth) void api.request('/auth/logout', { method: 'POST', auth }).catch(() => undefined);
  await changeAccount(null);
}
export async function deleteAccount(password: string) {
  const auth = get().auth?.token;
  if (!auth) return;
  await api.request('/me/delete', { auth, method: 'POST', body: { password } });
  if (auth === get().auth?.token) await changeAccount(null, true);
}
export async function rename(display_name: string) {
  const auth = get().auth?.token;
  if (!auth) return;
  const user = await api.request<AccountUser>('/me', { auth, method: 'PATCH', body: { display_name } });
  if (auth === get().auth?.token) update(current(), user);
}

function record(changes: Changes, event?: AccountEvent) {
  const { auth, changing } = get();
  if (changing) return;
  update(edit(current(), changes, auth ? event : undefined));
  if (auth) schedule(750);
}
export function like(track: Track) {
  const at = Date.now();
  const liked = get().library.likes[track.id] !== undefined;
  record({ [`like:${track.id}`]: liked ? null : { track, at } }, { type: liked ? 'unlike' : 'like', track_id: track.id, at });
}
export function played(track: Track, event: Extract<AccountEvent, { type: 'play' }>, first: boolean) {
  if (first) record({ [`track:${track.id}`]: track, [`history:${track.id}`]: { id: track.id, at: event.at } }, event);
  else if (get().auth) record({}, event);
}
export function searched(q: string) {
  if (q.trim()) record({ [searchKey(q)]: q }, { type: 'search', q, at: Date.now() });
}
export function playlist(name: string, tracks: Track[] = [], existing?: PlaylistLocal) {
  const at = Date.now();
  const item: PlaylistLocal = {
    id: 'pl_' + randomUUID(), createdAt: at, ...existing, updatedAt: at, name: name.trim(),
    trackIds: [...new Set([...(existing?.trackIds ?? []), ...tracks.map(t => t.id)])],
  };
  const changes: Changes = { [`playlist:${item.id}`]: item };
  for (const t of tracks) changes[`track:${t.id}`] = t;
  record(changes);
}
export function removePlaylist(p: PlaylistLocal, trackId?: string) {
  record({ [`playlist:${p.id}`]: trackId ? { ...p, updatedAt: Date.now(), trackIds: p.trackIds.filter(id => id !== trackId) } : null });
}

// Serialize index changes with sign-out. Audio files are never part of a cloud document.
export function updateDownloads(change: (previous: Downloads) => Downloads): Promise<void> {
  const { auth, changing } = get();
  if (changing) return Promise.reject(new Error('account_changed'));
  const job = writes.then(async () => {
    const downloads = change(get().downloads);
    await disk.write(downloadsKey(auth), JSON.stringify(downloads));
    set({ downloads });
  });
  writes = job.catch(() => undefined);
  return job;
}
