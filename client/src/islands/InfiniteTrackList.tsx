/**
 * A numbered track list that keeps loading as you scroll.
 *
 * The first page arrives server-rendered, so the list is real content before any
 * JavaScript runs; the island only takes over when it scrolls into view and then
 * appends pages from the same cursor API the backend already used.
 *
 * Rows are playable directly: the island holds full track objects, so pressing
 * play queues the list without the per-id resolve storm that the card shelves
 * need.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { artistPath, trackPath } from '../lib/nav';
import { fetchTrackPage, isExhausted, mergeTracks, PAGE_SIZE, type TrackSource } from '../lib/pages';
import { formatCount, formatDuration } from '../lib/format';
import { Icon } from './Icon';
import type { Track } from '../lib/types';

interface Props {
  initialTracks: Track[];
  initialCursor: string | null;
  source: TrackSource;
  contextLabel: string;
  contextHref?: string;
  /** Row number of the first item, for lists that continue a count. */
  startIndex?: number;
}

const SKELETON_ROWS = 3;

function Row({
  track,
  index,
  isCurrent,
  isPlaying,
  liked,
  onPlay,
  onLike,
}: {
  track: Track;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  liked: boolean;
  onPlay: () => void;
  onLike: () => void;
}) {
  return (
    <li
      className={`group grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3 rounded-[10px] px-2 py-2 transition-colors md:grid-cols-[40px_minmax(0,2.4fr)_minmax(0,1fr)_84px_64px_auto] md:gap-4 ${
        isCurrent ? 'bg-accent/5' : 'hover:bg-surface-2'
      }`}
      data-track-id={track.id}
    >
      <div className="relative grid h-10 w-10 place-items-center">
        <span
          className="text-[13px] text-ink-2 nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
          aria-hidden="true"
        >
          {index + 1}
        </span>
        <button
          type="button"
          onClick={onPlay}
          disabled={!track.playable}
          aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
          className="absolute inset-0 grid place-items-center rounded-full text-ink-1 opacity-0 transition-opacity hover:text-ink-0 focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-40 group-hover:opacity-100 group-focus-within:opacity-100 touch-visible"
        >
          <Icon name={isCurrent && isPlaying ? 'pause' : 'play'} size={16} />
        </button>
      </div>

      <div className="flex min-w-0 items-center gap-3">
        <img
          src={track.artwork.small || '/default-artwork.svg'}
          alt=""
          width={40}
          height={40}
          loading="lazy"
          decoding="async"
          className="h-10 w-10 shrink-0 rounded-[6px] object-cover"
          onError={(event) => {
            event.currentTarget.onerror = null;
            event.currentTarget.src = '/default-artwork.svg';
          }}
        />
        <div className="min-w-0">
          <a
            href={trackPath(track)}
            title={track.title}
            className={`block truncate text-[14px] font-medium transition-colors hover:text-accent ${
              isCurrent ? 'text-accent' : 'text-ink-0'
            }`}
          >
            {track.title}
          </a>
          <a
            href={artistPath(track.artist)}
            className="block truncate text-[12.5px] text-ink-1 transition-colors hover:text-ink-0"
          >
            {track.artist.username}
          </a>
        </div>
      </div>

      <span className="hidden truncate text-[12.5px] text-ink-2 md:block">{track.genre ?? ''}</span>
      <span className="hidden text-right text-[12.5px] text-ink-2 nums md:block">
        {formatCount(track.playback_count)}
      </span>
      <span className="text-right text-[12.5px] text-ink-2 nums">{formatDuration(track.duration_ms)}</span>

      <div className="flex shrink-0 items-center justify-end gap-1">
        {!track.playable ? (
          <span className="rounded-full bg-surface-3 px-2 py-1 text-[10.5px] uppercase tracking-wide text-ink-2">
            Unavailable
          </span>
        ) : (
          <button
            type="button"
            onClick={onLike}
            aria-pressed={liked}
            aria-label={liked ? `Remove ${track.title} from liked` : `Like ${track.title}`}
            className={`grid h-9 w-9 place-items-center rounded-full transition-colors hover:bg-surface-3 ${
              liked ? 'text-accent' : 'text-ink-2 hover:text-ink-0'
            }`}
          >
            <Icon name={liked ? 'heart-filled' : 'heart'} size={15} />
          </button>
        )}
      </div>
    </li>
  );
}

export default function InfiniteTrackList({
  initialTracks,
  initialCursor,
  source,
  contextLabel,
  contextHref,
  startIndex = 0,
}: Props) {
  const [tracks, setTracks] = useState<Track[]>(initialTracks);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [finished, setFinished] = useState(!initialCursor);

  const sentinel = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true);
  const busy = useRef(false);
  const loaded = useRef<Track[]>(initialTracks);

  const playQueue = usePlayer((state) => state.playQueue);
  const playTrack = usePlayer((state) => state.playTrack);
  const toggle = usePlayer((state) => state.toggle);
  const currentId = usePlayer((state) => state.queue[state.index]?.id);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const likedMap = useLibrary((state) => state.liked);
  const toggleLike = useLibrary((state) => state.toggleLike);

  useEffect(() => {
    mounted.current = true;
    useLibrary.getState().hydrate();
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadMore = useCallback(async () => {
    if (busy.current || !cursor || finished) return;
    busy.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const page = await fetchTrackPage(source, cursor, PAGE_SIZE);
      if (!mounted.current) return;
      // A page that repeats what is already on screen is the end of the list,
      // even when the server still hands out a cursor.
      const nothingNew = isExhausted(loaded.current, page.items, page.next_cursor);
      const merged = mergeTracks(loaded.current, page.items);
      loaded.current = merged;
      setTracks(merged);
      setCursor(page.next_cursor);
      setFinished(nothingNew || page.items.length === 0);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      busy.current = false;
      if (mounted.current) setLoading(false);
    }
  }, [cursor, finished, source]);

  // Start fetching a screen early so the next rows are usually already there
  // when the reader reaches them.
  useEffect(() => {
    const node = sentinel.current;
    if (!node || finished) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: '800px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [finished, loadMore]);

  const play = (track: Track, index: number) => {
    if (track.id === currentId) {
      toggle();
      return;
    }
    if (tracks.length > 1) playQueue(tracks, index, { label: contextLabel, href: contextHref });
    else playTrack(track, { label: contextLabel, href: contextHref });
  };

  return (
    <div>
      <ol className="overflow-hidden rounded-[12px] border border-line bg-surface-1">
        {tracks.map((track, index) => (
          <Row
            key={track.id}
            track={track}
            index={startIndex + index}
            isCurrent={track.id === currentId}
            isPlaying={isPlaying}
            liked={Boolean(likedMap[track.id])}
            onPlay={() => play(track, index)}
            onLike={() => toggleLike(track)}
          />
        ))}
      </ol>

      {loading && (
        <div aria-hidden="true" className="mt-2 space-y-1">
          {Array.from({ length: SKELETON_ROWS }, (_, index) => (
            <div key={index} className="flex animate-pulse items-center gap-3 px-2 py-2">
              <div className="h-10 w-10 rounded-[6px] bg-surface-3" />
              <div className="h-3 w-1/3 rounded bg-surface-3" />
            </div>
          ))}
        </div>
      )}

      <div ref={sentinel} className="pt-3 text-center" role="status" aria-live="polite">
        {failed ? (
          <button
            type="button"
            onClick={() => void loadMore()}
            className="rounded-full border border-line px-3.5 py-1.5 text-[12.5px] text-ink-1 transition hover:border-line-strong hover:text-ink-0"
          >
            That page did not load. Try again
          </button>
        ) : loading ? (
          <span className="text-[12px] text-ink-2">Loading more…</span>
        ) : finished && tracks.length > PAGE_SIZE ? (
          <span className="text-[12px] text-ink-2">End of the list</span>
        ) : null}
      </div>
    </div>
  );
}
