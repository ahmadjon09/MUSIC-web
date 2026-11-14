import { Pause, Play } from 'lucide-react';
import { memo } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';
import { artistPath, trackPath } from '../lib/nav';
import type { Track } from '../lib/types';
import { usePlayer } from '../stores/player';
import { Artwork } from './Artwork';

interface TrackCardProps {
  track: Track;
  onPlay: () => void;
  /** Above the fold: load the cover now. */
  priority?: boolean;
  className?: string;
}

/**
 * A cover with its title and artist underneath, for shelves and grids. The cover
 * plays; the title opens the track; the artist opens the artist. Three separate,
 * generous targets, and a play button that is always visible because there is no hover on a phone.
 */
export const TrackCard = memo(function TrackCard({ track, onPlay, priority = false, className }: TrackCardProps) {
  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => isCurrent && state.isPlaying);
  return (
    <div className={cn('w-full min-w-0', className)}>
      <button
        type="button"
        onClick={onPlay}
        disabled={!track.playable}
        aria-label={`${isCurrent && isPlaying ? 'Pause' : 'Play'} ${track.title} by ${track.artist.username}`}
        className="group relative block w-full overflow-hidden rounded-md text-left shadow-1"
      >
        <Artwork art={track.artwork} seed={track.id} priority={priority} sizes="(min-width: 1024px) 200px, (min-width: 768px) 170px, 160px" className="w-full" />
        <span
          aria-hidden
          className={cn(
            'absolute bottom-2 right-2 grid size-11 place-items-center rounded-full bg-accent text-accent-ink shadow-2 transition-transform duration-150 group-active:scale-90',
            isCurrent && isPlaying && 'ring-2 ring-white/70',
          )}
        >
          {isCurrent && isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" className="ml-0.5" />}
        </span>
      </button>
      <Link to={trackPath(track)} className={cn('mt-2 flex min-h-6 items-center truncate text-[14px] font-medium leading-snug', isCurrent && 'text-accent-text')}>
        <span className="truncate">{track.title}</span>
      </Link>
      <Link to={artistPath(track.artist)} className="flex min-h-6 items-center truncate text-[13px] leading-snug text-ink-1">
        <span className="truncate">{track.artist.username}</span>
      </Link>
    </div>
  );
});

export function CardSkeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('w-full', className)}>
      <div className="skeleton aspect-square w-full" />
      <div className="skeleton mt-2 h-3.5 w-4/5 rounded" />
      <div className="skeleton mt-2 h-3 w-3/5 rounded" />
    </div>
  );
}
