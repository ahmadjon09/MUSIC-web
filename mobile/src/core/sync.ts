import type { MusicAPI } from './api';
import { fromEvents, missingTracks, patchFor, reconcile, type Documents, type Snapshot } from './library';
import { isTrack, type AccountUser, type MeResponse, type TrackList } from './model';

type Connection = {
  token: string;
  signal: AbortSignal;
  skipped: Set<string>;
  initial: boolean;
  current: () => Snapshot;
  update: (state: Snapshot, user?: AccountUser) => void;
};

/** One round trip per batch. Always re-read the local state after an await. */
export async function syncAccount(api: MusicAPI, session: Connection) {
  const { token: auth, signal, initial, current, update, skipped } = session;
  const version = current().version;
  if (initial || !Object.keys(patchFor(current())).length) {
    const [me, documents] = await Promise.all([
      initial ? api.request<MeResponse>('/me', { auth, signal }) : undefined,
      api.request<Documents>(`/me/state${initial || version === undefined ? '' : `?version=${version}`}`, { auth, signal }),
    ]);
    if (signal.aborted) return;
    const state = reconcile(current(), documents);
    if (me) update(fromEvents(state, me.library), me.user);
    else if (state !== current()) update(state);
  }
  const sent = patchFor(current());
  if (Object.keys(sent).length) {
    const remote = await api.request<Documents>('/me/state', { method: 'PATCH', body: { changes: sent }, auth, signal });
    if (signal.aborted) return;
    update(reconcile(current(), remote, sent));
  }
  const events = current().events.slice(0, 100);
  if (events.length) {
    await api.request('/me/events', { method: 'POST', body: { events }, auth, signal });
    if (signal.aborted) return;
    // Progress can have replaced a play with the same client_id while this was in flight.
    update({ ...current(), events: current().events.filter(item => !events.includes(item)) });
  }
  const ids = missingTracks(current().docs, skipped);
  if (ids.length) {
    const tracks = await api.request<TrackList>('/tracks/lookup', { method: 'POST', body: { ids }, signal });
    if (signal.aborted) return;
    const docs = { ...current().docs };
    for (const track of tracks.items) {
      if (isTrack(track) && ids.includes(track.id)) docs[`track:${track.id}`] ??= { value: track, revision: 0 };
    }
    ids.forEach(id => skipped.add(id));
    update({ ...current(), docs });
  }
}
