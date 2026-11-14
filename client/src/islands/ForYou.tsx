/**
 * "Picked for you" — a shelf built from what this browser has actually played.
 *
 * The library is local (likes, playlists, history in localStorage), so the
 * server cannot know a listener's taste. The island sends a handful of seed ids
 * and genre slugs and gets one ranked list back. With no history at all it stays
 * silent: an empty shelf is worse than no shelf, and the page already has the
 * chart for new visitors.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { listeningSnapshot, readSnapshot, LISTENING_TTL } from '../lib/listening-cache';
import { api } from '../lib/api';
import { topGenres } from '../lib/genre';
import { artistPath, trackPath } from '../lib/nav';
import { formatCount, formatDuration } from '../lib/format';
import { Icon } from './Icon';
import type { Track } from '../lib/types';

const EXCLUDE_LIMIT = 120;
const SEED_LIMIT = 4;
const SHOW = 12;

export default function ForYou() {
  const liked = useLibrary((state) => state.liked);
  const history = useLibrary((state) => state.history);
  const known = useLibrary((state) => state.tracks);

  const [tracks, setTracks] = useState<Track[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'empty'>('idle');

  useEffect(() => {
    useLibrary.getState().hydrate();
  }, []);

  const signals = useMemo(() => {
    const playedIds = history.map((entry) => entry.id).filter((id) => Boolean(known[id]));
    const likedTracks = Object.values(liked);
    const seeds = [...new Set([...playedIds.slice(0, 3), ...likedTracks.map((track) => track.id)])].slice(
      0,
      SEED_LIMIT,
    );
    const playedTracks = playedIds.slice(0, 20).map((id) => known[id]).filter((t): t is Track => Boolean(t));
    const genres = topGenres(
      likedTracks.map((track) => track.genre),
      playedTracks.map((track) => track.genre),
    );
    const exclude = [
      ...new Set([...Object.keys(liked), ...history.map((entry) => entry.id), ...Object.keys(known)]),
    ].slice(0, EXCLUDE_LIMIT);
    return { seeds, genres, exclude };
  }, [liked, history, known]);

  const signalsRef = useRef(signals);
  signalsRef.current = signals;
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      setStatus('loading');
      setError(false);
      try {
        const picks = await listeningSnapshot('auralis.picks.v1', async () => {
          const page = await api.recommendations({ ...signalsRef.current, limit: SHOW + 6 });
          return page.items.slice(0, SHOW);
        }, refresh > 0);
        if (!active) return;
        setTracks(picks);
        setStatus('ready');
        const snapshot = readSnapshot('auralis.picks.v1');
        timer = setTimeout(load, Math.max(1000, (snapshot?.at ?? Date.now()) + LISTENING_TTL - Date.now()));
      } catch {
        if (active) { setError(true); setStatus('ready'); }
      }
    };
    const initialLoad = setTimeout(load, 0);
    return () => { active = false; clearTimeout(initialLoad); clearTimeout(timer); };
  }, [refresh]);

  const playQueue = usePlayer((state) => state.playQueue);
  const toggle = usePlayer((state) => state.toggle);
  const currentId = usePlayer((state) => state.queue[state.index]?.id);
  const isPlaying = usePlayer((state) => state.isPlaying);



  const reasons = signals.genres.length > 0 ? signals.genres.slice(0, 2).join(' and ') : null;

  return (
    <section className="mb-10" aria-labelledby="for-you-heading">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 id="for-you-heading" className="text-[19px] font-semibold tracking-[-0.01em]">
          Picked for you
        </h2>
        <button type="button" disabled={status === 'loading'} onClick={() => setRefresh(value => value + 1)} className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-xs text-ink-1 disabled:opacity-50"><Icon name="refresh" size={16} /> Refresh picks</button>
        <span className="hidden text-[11.5px] text-ink-2 sm:block">
          {reasons ? `Because you keep playing ${reasons.replace(/-/g, ' ')}` : 'Based on your history'}
        </span>
      </div>

      {error && <p role="status" className="mb-4 text-sm text-ink-2">Could not refresh picks. Your previous selection is unchanged. Try again.</p>}
      {status === 'loading' && tracks.length === 0 ? (
        <ul className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <li key={index} className="animate-pulse">
              <div className="mb-2.5 aspect-square rounded-[12px] bg-surface-2" />
              <div className="h-3 w-3/4 rounded bg-surface-2" />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4">
          {tracks.map((track, index) => {
            const isCurrent = track.id === currentId;
            return (
              <li key={track.id} className="group relative flex w-40 shrink-0 snap-start flex-col gap-2.5 sm:w-48">
                <div className="relative">
                  <a href={trackPath(track)} className="block overflow-hidden rounded-[12px]">
                    <img
                      src={track.artwork.medium ?? track.artwork.small ?? '/default-artwork.svg'}
                      alt={`${track.title} artwork`}
                      width={320}
                      height={320}
                      loading="lazy"
                      decoding="async"
                      className="aspect-square w-full object-cover transition-transform duration-200 ease-[var(--ease-out-quint)] group-hover:scale-[1.02]"
                      onError={(event) => {
                        event.currentTarget.onerror = null;
                        event.currentTarget.src = '/default-artwork.svg';
                      }}
                    />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      if (isCurrent) return toggle();
                      if (tracks.length > 1)
                        playQueue(tracks, index, { label: 'Picked for you', href: '/' });
                    }}
                    aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                    className="absolute bottom-2 right-2 grid h-11 w-11 place-items-center rounded-full bg-accent text-[var(--color-accent-ink)] shadow-[0_6px_20px_-6px_rgba(0,0,0,.7)] transition-transform duration-150 ease-[var(--ease-out-quint)] hover:scale-105 active:scale-95"
                  >
                    <Icon name={isCurrent && isPlaying ? 'pause' : 'play'} size={18} />
                  </button>
                </div>
                <div className="min-w-0">
                  <a
                    href={trackPath(track)}
                    title={track.title}
                    className="line-clamp-2 text-[13.5px] font-medium leading-[1.35] text-ink-0 transition-colors hover:text-accent"
                  >
                    {track.title}
                  </a>
                  <a
                    href={artistPath(track.artist)}
                    className="mt-1 block truncate text-[12.5px] text-ink-1 transition-colors hover:text-ink-0"
                  >
                    {track.artist.username}
                  </a>
                  <p className="mt-1 text-[11.5px] text-ink-2 nums">
                    {formatCount(track.playback_count)} plays · {formatDuration(track.duration_ms)}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
