import { useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from './api';
import { uniqueTracks, type Genre, type TrackList, type Track } from './model';
import { useStore } from './store';

export function useSaved() {
  const saved = useStore(state => state.downloads);
  return useMemo(() => Object.values(saved).sort((a, b) => b.at - a.at).map(entry => entry.track), [saved]);
}

export function useGenres() {
  const online = useStore(state => state.online);
  return useQuery({
    queryKey: ['genres'], queryFn: ({ signal }) => api.request<Genre[]>('/genres', { signal }),
    enabled: online, staleTime: 3600_000,
  });
}
export const chartsPath = '/charts?limit=30';
export function useTracks(path: string) {
  const online = useStore(state => state.online);
  const query = useInfiniteQuery({
    queryKey: ['tracks', path], initialPageParam: '', enabled: !!path && online,
    queryFn: ({ pageParam, signal }) => api.request<TrackList>(path + (pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''), { signal }),
    getNextPageParam: (last, _pages, _prev, seen) => last.next_cursor && !seen.includes(last.next_cursor) ? last.next_cursor : undefined,
  });
  const tracks = useMemo(() => uniqueTracks(query.data?.pages.flatMap(p => p.items) ?? []), [query.data]);
  return { ...query, tracks };
}
export function usePicks() {
  const user = useStore(s => s.auth);
  const online = useStore(s => s.online);
  return useQuery({
    queryKey: ['picks', user?.user.id], enabled: !!user && online,
    queryFn: async ({ signal }) => {
      const result = await api.request<TrackList>('/recommendations?limit=16', { auth: user?.token, signal });
      return uniqueTracks(result.items);
    },
    gcTime: 0,
  });
}

export const moods = [
  { name: 'Chill mood', genres: ['ambient', 'soul', 'chill', 'lo-fi', 'jazz'] },
  { name: 'Energy', genres: ['pop', 'rock', 'dance', 'electronic', 'house'] },
  { name: 'Focus', genres: ['classical', 'ambient', 'jazz', 'lo-fi'] },
  { name: 'Night', genres: ['hip-hop', 'r&b', 'techno', 'synthwave', 'house'] },
];
export function moodTracks(tracks: Track[], genres: string[]) {
  const matches = tracks.filter(t => genres.includes((t.genre ?? '').toLowerCase()));
  return matches.length ? matches : tracks;
}
