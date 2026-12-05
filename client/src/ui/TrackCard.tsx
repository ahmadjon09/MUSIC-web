import { t } from '../lib/i18n';
import { Pause, Play } from 'lucide-react';
import { memo } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';
import { trackPath } from '../lib/nav';
import type { CSSProperties } from 'react';
import type { Track } from '../lib/types';
import { usePlayer } from '../stores/player';
import { Artwork } from './Artwork';
import { auraFor } from './aura';

interface TrackCardProps {
  track: Track;
  onPlay: () => void;
  /** Above the fold: load the cover now. */
  priority?: boolean;
  className?: string;
}

/**
 * A cover with its title and artist underneath, for shelves and grids. The cover
 * plays; the text beneath it opens the track page. Two generous targets (the text block
 * is one 44px link rather than two cramped ones), and a play button that is always
 * visible because there is no hover on a phone. The artist is one tap further, on the track page.
 */
export const TrackCard = memo(function TrackCard({ track, onPlay, priority = false, className }: TrackCardProps) {
  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => isCurrent && state.isPlaying);
  return (
    <div className={cn('group/art w-full min-w-0 rounded-xl p-1.5 transition-colors duration-200 hover:bg-surface-2/70', className)} style={{ '--aura': auraFor(track.id) } as CSSProperties}>
      <button
        type="button"
        onClick={onPlay}
        disabled={!track.playable}
        data-testid="play-card"
        aria-label={t("{action} {title} by {artist}", { action: isCurrent && isPlaying ? t("Pause") : t("Play"), title: track.title, artist: track.artist.username })}
        className="cover-shade art-glow relative block w-full overflow-hidden rounded-lg text-left"
      >
        <Artwork art={track.artwork} seed={track.id} priority={priority} sizes="(min-width: 1024px) 200px, (min-width: 768px) 170px, 160px" className="w-full" />
        <span
          aria-hidden
          className={cn(
            'absolute bottom-2 right-2 grid size-10 place-items-center rounded-full bg-accent text-accent-ink shadow-2 transition-all duration-200 group-hover/art:-translate-y-0.5 group-hover/art:scale-105 group-active:scale-90',
            isCurrent && isPlaying && 'ring-2 ring-white/70',
          )}
        >
          {isCurrent && isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
        </span>
        {isCurrent && (
          <span aria-hidden className="absolute left-2 top-2 grid h-6 place-items-center rounded-full bg-black/55 px-2 text-[9.5px] font-bold uppercase tracking-[0.12em] text-white backdrop-blur">
            {t('Playing')}
          </span>
        )}
      </button>
      <Link to={trackPath(track)} className="-mx-1 mt-1 block min-h-11 rounded-lg px-1 py-1.5">
        <span className={cn('block truncate text-[14px] font-semibold leading-snug', isCurrent && 'text-accent-text')}>{track.title}</span>
        <span className="block truncate text-[12.5px] leading-snug text-ink-1">{track.artist.username}</span>
      </Link>
    </div>
  );
});

export function CardSkeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('w-full', className)}>
      <div className="skeleton aspect-square w-full rounded-lg" />
      <div className="skeleton mt-2 h-3.5 w-4/5 rounded" />
      <div className="skeleton mt-2 h-3 w-3/5 rounded" />
    </div>
  );
}
