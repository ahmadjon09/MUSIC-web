import { t } from '../lib/i18n';
import { Ellipsis } from 'lucide-react';
import { memo } from 'react';
import { cn } from '../lib/cn';
import { formatDuration } from '../lib/format';
import type { Track } from '../lib/types';
import { useModals } from '../modals/useModals';
import { usePlayer } from '../stores/player';
import { Artwork } from './Artwork';
import { IconButton } from './Button';
import { LikeButton } from './LikeButton';

/** Three bars that dance while the track plays and rest when it is paused. */
export function Equalizer({ playing, tone = 'ink' }: { playing: boolean; tone?: 'ink' | 'accent' }) {
  return (
    <span aria-hidden className="flex h-4 items-end gap-[3px]">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={cn('w-[3px] origin-bottom rounded-full', tone === 'accent' ? 'bg-accent-text' : 'bg-accent-ink')}
          style={{ height: '100%', transform: 'scaleY(0.35)', animation: playing ? `eq ${0.9 + i * 0.17}s ease-in-out ${i * 0.12}s infinite` : undefined }}
        />
      ))}
    </span>
  );
}

export const ROW_HEIGHT = 64;

interface TrackRowProps {
  track: Track;
  /** Play this row (the list decides what queue that means). */
  onPlay: () => void;
  rank?: number;
  /** Replaces the heart and menu, for rows with their own actions. */
  trailing?: React.ReactNode;
}

/**
 * One track in a list. 64px tall, so a long list can be virtualised and never shifts.
 * The whole left side plays; the heart and the menu are separate 44px targets, so a
 * thumb aiming for one cannot hit the other.
 */
export const TrackRow = memo(function TrackRow({ track, onPlay, rank, trailing }: TrackRowProps) {
  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => isCurrent && state.isPlaying);
  const { open } = useModals();

  return (
    <div className={cn('group/track-row flex h-16 items-center gap-1 rounded-xl pl-4 pr-1 transition-colors duration-200 hover:bg-surface-2/65', !track.playable && 'opacity-50')}>
      {rank !== undefined && <span className="w-6 shrink-0 text-center text-[14px] tabular-nums text-ink-2">{rank}</span>}
      <button
        type="button"
        onClick={onPlay}
        disabled={!track.playable}
        data-testid="play-row"
        className="flex h-16 min-w-0 flex-1 items-center gap-3 rounded-md text-left"
      >
        <span className="relative size-12 shrink-0">
          <Artwork art={track.artwork} seed={track.id} sizes="48px" className="size-12" />
          {isCurrent && (
            <span className="absolute inset-0 grid place-items-center rounded-md bg-accent/90">
              <Equalizer playing={isPlaying} />
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className={cn('block truncate text-[15px] font-medium leading-snug', isCurrent && 'text-accent-text')}>{track.title}</span>
          <span className="block truncate text-[13px] leading-snug text-ink-1">{track.artist.username}</span>
          {/* Visible text is the accessible name (so voice control can say it); the action is added after it. */}
          <span className="sr-only">{isCurrent && isPlaying ? ', pause' : ', play'}</span>
        </span>
      </button>
      <span className="hidden w-12 shrink-0 text-right text-[13px] tabular-nums text-ink-2 sm:block">{formatDuration(track.duration_ms)}</span>
      {trailing ?? (
        <>
          <LikeButton track={track} />
          <IconButton label={t("More options for {v0}", { v0: track.title })} onClick={() => open('track', track.id)}>
            <Ellipsis size={22} aria-hidden />
          </IconButton>
        </>
      )}
    </div>
  );
});

export function TrackRowSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div aria-hidden role="presentation">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex h-16 items-center gap-3 px-4">
          <div className="skeleton size-12 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="skeleton h-3.5 rounded" style={{ width: `${62 - (i % 3) * 12}%` }} />
            <div className="skeleton h-3 rounded" style={{ width: `${38 - (i % 2) * 8}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
