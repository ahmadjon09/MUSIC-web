import { cachedArtwork, rememberArtwork } from '../lib/artworkCache';
import { memo, useEffect, useRef, useState } from 'react';
import { generateArtworkDataUrl } from '../lib/artwork';
import { ownImage } from '../lib/sanitize';
import { cn } from '../lib/cn';
import type { Artwork as ArtworkSet } from '../lib/types';

interface ArtworkProps {
  art?: Partial<ArtworkSet> | null;
  /** Anything stable per item (the id): decides which generated cover is used when there is none. */
  seed: string;
  alt?: string;
  /** `sizes` hint for the browser's srcset choice, e.g. "(min-width: 768px) 180px, 44vw". */
  sizes?: string;
  /** Above the fold: load now and at high priority instead of lazily. */
  priority?: boolean;
  round?: boolean;
  className?: string;
}

/**
 * A cover that never shifts the layout and never shows a broken image.
 *
 * The box is square from the first paint (aspect-ratio, not the image's size), a quiet
 * shimmer stands in until the image decodes, and the picture fades in over it. If the
 * address fails or there is none, a generated cover derived from `seed` takes its
 * place, so every track has a cover and none depends on a third party being up.
 * The API publishes three sizes (120, 300 and 600px); srcset lets the browser pick
 * the one that matches the screen's density instead of always fetching the largest.
 */
export const Artwork = memo(function Artwork({ art, seed, alt = '', sizes, priority = false, round = false, className }: ArtworkProps) {
  const small = ownImage(art?.small);
  const medium = ownImage(art?.medium);
  const large = ownImage(art?.large);
  const cached = cachedArtwork(seed);
  const primary = cached ?? medium ?? small ?? large;
  const srcSet = [small && `${small} 120w`, medium && `${medium} 300w`, large && `${large} 600w`].filter(Boolean).join(', ');

  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(Boolean(cached));
  const img = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(Boolean(cached) || Boolean(img.current?.complete && img.current.naturalWidth > 0));
  }, [primary, cached]);

  const src = failed || !primary ? generateArtworkDataUrl(seed) : primary;
  const ready = loaded || failed || !primary;

  return (
    <div className={cn('relative aspect-square overflow-hidden bg-surface-2', round ? 'rounded-full' : 'rounded-md', className)}>
      {!ready && <div aria-hidden className="skeleton absolute inset-0 rounded-none" />}
      <img
        ref={img}
        src={src}
        srcSet={cached || failed || !primary ? undefined : srcSet || undefined}
        sizes={failed || !primary ? undefined : sizes}
        alt={alt}
        width={300}
        height={300}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        fetchPriority={priority ? 'high' : 'auto'}
        draggable={false}
        onLoad={(event) => {
          if (!failed) rememberArtwork(seed, event.currentTarget.currentSrc || primary || '');
          setLoaded(true);
        }}
        onError={() => setFailed(true)}
        className={cn('absolute inset-0 size-full object-cover transition-opacity duration-200', ready ? 'opacity-100' : 'opacity-0')}
      />
    </div>
  );
});
