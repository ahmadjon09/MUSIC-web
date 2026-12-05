import { ListMusic } from 'lucide-react';
import { cn } from '../lib/cn';
import type { Track } from '../lib/types';
import { Artwork } from './Artwork';

/**
 * A playlist's cover: the photo the listener framed for it, else the first four tracks'
 * covers in a square, else a quiet icon when it is empty.
 */
export function PlaylistCover({
  tracks,
  seed,
  cover,
  className,
}: {
  tracks: readonly Track[];
  seed: string;
  /** A framed cover photo (hosted URL or small data URL), when the playlist has one. */
  cover?: string | null;
  className?: string;
}) {
  const fillWidth = !/\b(?:w-|size-)/.test(className ?? '');
  if (cover) {
    return (
      <img
        src={cover}
        alt=""
        aria-hidden
        className={cn('playlist-cover-art aspect-square rounded-md bg-surface-3 object-cover', fillWidth && 'w-full', className)}
      />
    );
  }
  const shown = tracks.slice(0, 4);
  if (shown.length === 0) {
    return (
      <div className={cn('grid aspect-square place-items-center rounded-md bg-surface-3 text-ink-2', fillWidth && 'w-full', className)} aria-hidden>
        <ListMusic size={36} />
      </div>
    );
  }
  if (shown.length < 4) {
    return <Artwork art={shown[0]!.artwork} seed={`${seed}-${shown[0]!.id}`} sizes="160px" className={cn('playlist-cover-art', fillWidth && 'w-full', className)} />;
  }
  return (
    <div className={cn('grid aspect-square grid-cols-2 grid-rows-2 overflow-hidden rounded-md bg-surface-2', fillWidth && 'w-full', className)} aria-hidden>
      {shown.map((track) => (
        <Artwork key={track.id} art={track.artwork} seed={track.id} sizes="80px" className="playlist-cover-art rounded-none" />
      ))}
    </div>
  );
}
