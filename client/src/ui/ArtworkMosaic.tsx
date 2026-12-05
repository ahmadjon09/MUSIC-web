import type { Track } from '../lib/types';
import { cn } from '../lib/cn';
import { Artwork } from './Artwork';

/**
 * A handful of real covers, tilted and overlapping. It is the visual signature of a
 * page whose subject is a collection (a chart, a library, an artist): no placeholder
 * gradients when there are actual sleeves to show.
 */
export function ArtworkMosaic({ tracks, className, count = 6, tilt = -6 }: { tracks: readonly Track[]; className?: string; count?: number; tilt?: number }) {
  const covers = tracks.filter((track) => track.artwork.small || track.artwork.medium).slice(0, count);
  if (covers.length === 0) return null;
  return (
    <div aria-hidden className={cn('relative aspect-square w-full select-none', className)} style={{ transform: `rotate(${tilt}deg)` }}>
      <div className="grid h-full w-full grid-cols-3 grid-rows-3 gap-1.5">
        {covers.map((track, index) => (
          <span
            key={track.id}
            className={`relative block overflow-hidden rounded-lg shadow-2 ring-1 ring-white/10 ${index === 0 ? 'col-span-2 row-span-2' : ''}`}
            style={{ transform: `translateY(${(index % 3) * 3}px) scale(${1 - (index % 3) * 0.02})` }}
          >
            <Artwork art={track.artwork} seed={track.id} sizes="(min-width: 1024px) 110px, 80px" className="size-full rounded-none" />
          </span>
        ))}
      </div>
      <span className="pointer-events-none absolute -inset-4 -z-10 rounded-full bg-accent/10 blur-3xl" />
    </div>
  );
}
