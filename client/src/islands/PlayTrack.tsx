/**
 * The buttons on a track page: play / add to queue / like.
 *
 * The track is already fully known at render time, so this island takes the
 * object directly instead of re-fetching it — the only reason it is an island at
 * all is that the player lives in localStorage-backed zustand stores.
 */

import { useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { Icon } from './Icon';
import type { Track } from '../lib/types';

interface Props {
  track: Track;
  /** Ids of the surrounding list, so "next" continues the album or related shelf. */
  contextIds?: string[];
  contextLabel?: string;
  contextHref?: string;
  variant?: 'hero' | 'inline';
}

export default function PlayTrack({ track, contextIds, contextLabel, contextHref, variant = 'hero' }: Props) {
  const playQueue = usePlayer((state) => state.playQueue);
  const playTrack = usePlayer((state) => state.playTrack);
  const enqueue = usePlayer((state) => state.enqueue);
  const toggle = usePlayer((state) => state.toggle);

  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => state.isPlaying);

  const liked = useLibrary((state) => Boolean(state.liked[track.id]));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const [justLiked, setJustLiked] = useState(false);

  const context = { label: contextLabel ?? 'Track page', href: contextHref ?? `/track/${track.id}` };

  const onPlay = () => {
    if (isCurrent) {
      toggle();
      return;
    }
    if (contextIds && contextIds.length > 1) {
      const index = contextIds.indexOf(track.id);
      // Resolve the whole context so queue order matches what the page showed.
      void usePlayer.getState().playQueueByIds(contextIds, Math.max(0, index), context);
      return;
    }
    playTrack(track, context);
  };

  const onLike = () => {
    toggleLike(track);
    if (!liked) {
      setJustLiked(true);
      window.setTimeout(() => setJustLiked(false), 1200);
    }
  };

  const size = variant === 'hero' ? 'h-11 px-5 text-[14px]' : 'h-9 px-4 text-[13px]';

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        onClick={onPlay}
        disabled={!track.playable}
        className={`inline-flex items-center gap-2 rounded-full bg-accent font-semibold text-[var(--color-accent-ink)] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50 ${size}`}
      >
        <Icon name={isCurrent && isPlaying ? 'pause' : 'play'} size={variant === 'hero' ? 16 : 14} />
        {isCurrent && isPlaying ? 'Pause' : isCurrent ? 'Resume' : 'Play'}
      </button>

      <button
        type="button"
        onClick={() => enqueue(track, context)}
        className={`inline-flex items-center gap-2 rounded-full border border-line font-medium text-ink-1 transition hover:border-line-strong hover:text-ink-0 ${size}`}
      >
        <Icon name="queue-add" size={15} />
        Queue
      </button>

      <button
        type="button"
        onClick={onLike}
        aria-pressed={liked}
        className={`inline-flex items-center gap-2 rounded-full border px-3.5 font-medium transition ${
          liked ? 'border-accent/40 bg-accent/10 text-accent' : 'border-line text-ink-1 hover:border-line-strong hover:text-ink-0'
        } ${variant === 'hero' ? 'h-11 text-[14px]' : 'h-9 text-[13px]'}`}
      >
        <Icon name={liked ? 'heart-filled' : 'heart'} size={15} />
        <span className="sr-only">{liked ? 'Remove from likes' : 'Add to likes'}</span>
        <span aria-live="polite" className="tabular-nums">{justLiked ? 'Saved' : 'Like'}</span>
      </button>
    </div>
  );
}
