/**
 * Every read the screens make, as a hook.
 *
 * Lists are infinite queries over the API's opaque cursors: ask for a page, append
 * what came back, stop when the server stops handing out cursors. Pages from the
 * catalogue overlap (an upload can appear on two pages, and a retry can return the
 * same page twice), so `flattenTracks` drops repeats instead of trusting the offsets.
 *
 * Results sit in the query cache, so returning to a screen shows what it showed before
 * at once and refreshes behind it. That is also what makes "Back" feel instant.
 */
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useAccount } from '../stores/account';
import { api } from '../lib/api';
import { listeningSnapshot, LISTENING_TTL } from '../lib/listening-cache';
import { rememberTracks, knownTrack } from '../lib/trackCache';
import type { Artist, ArtistList, Playlist, PlaylistList, Track, TrackList } from '../lib/types';

export const PAGE = 24;

export const qk = {
  charts: ['charts'] as const,
  genres: ['genres'] as const,
  genre: (slug: string) => ['genre', slug] as const,
  search: (type: 'tracks' | 'artists' | 'playlists', q: string) => ['search', type, q] as const,
  track: (id: string) => ['track', id] as const,
  related: (id: string) => ['related', id] as const,
  artist: (id: string) => ['artist', id] as const,
  artistTracks: (id: string) => ['artist-tracks', id] as const,
  playlist: (id: string) => ['playlist', id] as const,
  playlistRelated: (id: string) => ['playlist-related', id] as const,
  seeded: (seeds: string) => ['seeded', seeds] as const,
  picks: ['picks'] as const,
  uptime: ['uptime'] as const,
  lyrics: (id: string) => ['lyrics', id] as const,
  suggest: (q: string) => ['suggest', q] as const,
};

/* ------------------------------------------------------------------ helpers */

/** The tracks of every loaded page, in order, each once. */
export function flattenTracks(data: InfiniteData<TrackList> | undefined): Track[] {
  if (!data) return [];
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const page of data.pages) {
    for (const track of page.items) {
      if (seen.has(track.id)) continue;
      seen.add(track.id);
      out.push(track);
    }
  }
  return out;
}

export function flattenItems<T extends { id: string }>(data: InfiniteData<{ items: T[] }> | undefined): T[] {
  if (!data) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const page of data.pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

type Page<T> = { items: T[]; next_cursor: string | null };

function useCursorQuery<T extends Page<unknown>>(
  key: readonly unknown[],
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<T>,
  options: { enabled?: boolean; staleTime?: number } = {},
) {
  return useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const page = await fetchPage(pageParam, signal);
      const items = page.items as unknown[];
      if (items.length > 0 && typeof (items[0] as Track).duration_ms === 'number') rememberTracks(items as Track[]);
      return page;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: options.enabled ?? true,
    staleTime: options.staleTime,
  });
}

/* ------------------------------------------------------------------ catalogue */

export const useCharts = () => useCursorQuery<TrackList>(qk.charts, (cursor) => api.charts(PAGE, cursor), { staleTime: 120_000 });

export const useGenres = () => useQuery({ queryKey: qk.genres, queryFn: () => api.genres(), staleTime: 3_600_000 });

export const useGenreTracks = (slug: string) =>
  useCursorQuery<TrackList>(qk.genre(slug), (cursor) => api.genre(slug, PAGE, cursor));

export const useSearchTracks = (q: string) =>
  useCursorQuery<TrackList>(qk.search('tracks', q), (cursor, signal) => api.searchTracks(q, cursor, PAGE, signal), { enabled: q.trim().length > 0, staleTime: 300_000 });

export const useSearchArtists = (q: string) =>
  useCursorQuery<ArtistList>(qk.search('artists', q), (cursor) => api.searchArtists(q, cursor, PAGE), { enabled: q.trim().length > 0, staleTime: 300_000 });

export const useSearchPlaylists = (q: string) =>
  useCursorQuery<PlaylistList>(qk.search('playlists', q), (cursor) => api.searchPlaylists(q, cursor, PAGE), { enabled: q.trim().length > 0, staleTime: 300_000 });

/** A track by id. Whatever a list already loaded is used at once; the page refreshes it behind. */
export function useTrack(id: string, enabled = true) {
  return useQuery({
    enabled: enabled && id.length > 0,
    queryKey: qk.track(id),
    queryFn: async () => {
      const { track } = await api.track(id);
      rememberTracks([track]);
      return track;
    },
    initialData: () => knownTrack(id),
    staleTime: 180_000,
  });
}

/** Tracks like this one, as deep as the catalogue goes. */
export const useRelated = (id: string) =>
  useCursorQuery<TrackList>(qk.related(id), (cursor, signal) => api.related(id, PAGE, cursor, signal), { staleTime: 300_000 });

export const useArtist = (id: string) =>
  useQuery<Artist>({ queryKey: qk.artist(id), queryFn: () => api.artist(id), staleTime: 300_000 });

export const useArtistTracks = (id: string) =>
  useCursorQuery<TrackList>(qk.artistTracks(id), (cursor) => api.artistTracks(id, cursor, PAGE), { staleTime: 300_000 });

export const usePlaylist = (id: string, enabled = true) =>
  useQuery<Playlist>({
    queryKey: qk.playlist(id),
    queryFn: async () => {
      const playlist = await api.playlist(id);
      if (playlist.tracks) rememberTracks(playlist.tracks);
      return playlist;
    },
    enabled,
    staleTime: 300_000,
  });

/** Music that goes with a catalogue playlist, far deeper than the playlist itself. */
export const usePlaylistRelated = (id: string, enabled = true) =>
  useCursorQuery<TrackList>(qk.playlistRelated(id), (cursor) => api.playlistRelated(id, PAGE, cursor), { enabled, staleTime: 300_000 });

/**
 * Picks seeded from tracks (a playlist of your own, say). Pages like any list; the
 * seeds are part of the key, so a changed playlist is a new list.
 */
export function useSeededPicks(seeds: string[], exclude: string[], enabled = true) {
  const key = seeds.join(',');
  return useCursorQuery<TrackList>(
    qk.seeded(key),
    (cursor, signal) => api.recommendations({ seeds, exclude, limit: PAGE, cursor }, signal),
    { enabled: enabled && seeds.length > 0, staleTime: 300_000 },
  );
}

export const useLyrics = (id: string | undefined) =>
  useQuery({ queryKey: qk.lyrics(id ?? ''), queryFn: () => api.lyrics(id!), enabled: Boolean(id), staleTime: 3_600_000, retry: 1 });

export const useSuggestions = (q: string) =>
  useQuery({
    queryKey: qk.suggest(q),
    queryFn: ({ signal }) => api.suggestions(q, signal),
    enabled: q.trim().length >= 2,
    staleTime: 60_000,
  });

/* ------------------------------------------------------------------ status */

export const useUptime = () =>
  useQuery({
    queryKey: qk.uptime,
    queryFn: ({ signal }) => api.uptime(signal),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: 2,
  });

/* ------------------------------------------------------------------ picks */

export interface PickSignals {
  seeds: string[];
  genres: string[];
  exclude: string[];
}

/**
 * "Picked for you". The shelf is a snapshot kept for twelve hours so it does not
 * reshuffle on every visit (a refresh button asks for a new one), and a failed
 * refresh keeps the previous picks. Signing in or out clears it, because for a signed-in
 * listener the picks also draw on what the account has stored.
 */
export function usePicks(signals: PickSignals, enabled: boolean) {
  const owner = useAccount((s) => s.user?.id ?? 'guest');
  return useQuery({
    queryKey: [...qk.picks, owner],
    enabled,
    staleTime: LISTENING_TTL,
    queryFn: () =>
      listeningSnapshot(`auralis.picks.v1.${owner}`,  async () => {
        const page = useAccount.getState().user ? await api.feed() : await api.recommendations({ ...signals, limit: 18 });
        rememberTracks(page.items);
        return page.items.slice(0, 12);
      }),
  });
}
