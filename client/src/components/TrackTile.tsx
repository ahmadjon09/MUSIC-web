/**
 * One track card for the client-rendered rows.
 *
 * The server-rendered shelves use `TrackCard.astro`; islands cannot, so this is
 * the same card in React, used by every hydrated row (picked for you, the
 * history rows, the personal rows). The behaviour lives here once: tapping play
 * on the current track pauses it, tapping play on any other track replaces the
 * queue with this row and starts at that position.
 */

import { usePlayer } from '../stores/player';
import { artistPath, trackPath } from '../lib/nav';
import { formatCount, formatDuration } from '../lib/format';
import { Icon } from '../islands/Icon';
import type { Track } from '../lib/types';

interface Props {
  track: Track;
  /** The row this card belongs to; becomes the queue when play is pressed. */
  row: Track[];
  index: number;
  label: string;
  href: string;
  eager?: boolean;
}

export function TrackTile({ track, row, index, label, href, eager = false }: Props) {
  const playQueue = usePlayer((state) => state.playQueue);
  const toggle = usePlayer((state) => state.toggle);
  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => state.isPlaying);

  return (
    <article className="group flex min-w-0 flex-col gap-2.5">
      <div className="relative">
        <a href={trackPath(track)} className="block overflow-hidden rounded-[12px]">
          <img
            src={track.artwork.medium ?? track.artwork.small ?? '/default-artwork.svg'}
            alt={`${track.title} artwork`}
            width={320}
            height={320}
            loading={eager ? 'eager' : 'lazy'}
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
            playQueue(row, index, { label, href });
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
    </article>
  );
}
