/**
 * Paged track lists for the infinite scroll islands.
 *
 * Every list page (charts, genre, artist, search) paginates the same way: ask
 * for a page, append what came back, remember the cursor, stop when the server
 * stops handing out cursors. Keeping that in one place is what stops four
 * screens from growing four subtly different loop bugs.
 */

import { api } from './api';
import type { Track, TrackList } from './types';

export type TrackSource =
  | { kind: 'charts' }
  | { kind: 'genre'; slug: string }
  | { kind: 'artist'; artistId: string }
  | { kind: 'search'; query: string };

export const PAGE_SIZE = 24;

export function fetchTrackPage(
  source: TrackSource,
  cursor: string | null,
  limit = PAGE_SIZE,
  signal?: AbortSignal,
): Promise<TrackList> {
  switch (source.kind) {
    case 'charts':
      return api.charts(limit, cursor);
    case 'genre':
      return api.genre(source.slug, limit, cursor);
    case 'artist':
      return api.artistTracks(source.artistId, cursor, limit);
    case 'search':
      return api.searchTracks(source.query, cursor, limit, signal);
  }
}

/**
 * Append a page, dropping ids that are already on screen. provider_beta repeats
 * tracks across pages (an upload can appear twice with different ids, and a
 * retry can return the same page twice), so the list dedupes rather than
 * trusting the offset arithmetic.
 */
export function mergeTracks(existing: Track[], incoming: Track[]): Track[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((track) => track.id));
  const fresh: Track[] = [];
  for (const track of incoming) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    fresh.push(track);
  }
  return fresh.length === 0 ? existing : [...existing, ...fresh];
}

/** A page that returns nothing new means the list is finished. */
export function isExhausted(previous: Track[], next: Track[], cursor: string | null): boolean {
  if (!cursor) return true;
  return mergeTracks(previous, next) === previous;
}
