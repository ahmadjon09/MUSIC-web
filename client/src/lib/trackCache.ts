/**
 * Tracks the app has already seen this session, by id.
 *
 * Lists load tracks; a sheet opened from a row ("more options", "add to playlist")
 * needs the same track a moment later. Without this it would fetch it again and show
 * a spinner for something already on screen. Bounded, so a long session cannot grow it
 * without limit; the oldest entries leave first.
 */
import type { Track } from './types';

const LIMIT = 600;
const seen = new Map<string, Track>();

export function rememberTracks(tracks: readonly Track[]): void {
  for (let track of tracks) {
    const previous = seen.get(track.id);
    if (previous) track = { ...track, artwork: { ...previous.artwork, ...Object.fromEntries(Object.entries(track.artwork ?? {}).filter(([, value]) => Boolean(value))) } };
    seen.delete(track.id); // re-insert so it counts as recent
    seen.set(track.id, track);
  }
  while (seen.size > LIMIT) {
    const oldest = seen.keys().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}

export const knownTrack = (id: string): Track | undefined => seen.get(id);
