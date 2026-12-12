import { cachedArtwork, rememberArtwork } from '../lib/artworkCache';
import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { generateArtworkDataUrl } from '../lib/artwork';
import { networkLevel, networkProfile, subscribeNetwork } from '../lib/network';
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

/** Subscribe to the connection level so every cover on screen re-plans at once. */
function useNetworkLevel() {
  return useSyncExternalStore(subscribeNetwork, networkLevel, () => 'fast' as const);
}

/**
 * A cover that never shifts the layout and never shows a broken image.
 *
 * The box is square from the first paint (aspect-ratio, not the image's size), a quiet
 * shimmer stands in until the image decodes, and the picture fades in over it. If the
 * address fails or there is none, a generated cover derived from `seed` takes its
 * place, so every track has a cover and none depends on a third party being up.
 *
 * The API publishes three sizes (120, 300 and 600px). Which one a list asks for — and
 * whether it asks at all — follows the connection: a weak link gets the 120 px art,
 * and covers further down the page wait until the connection can carry them. A cover
 * is never worth a stall in the music, so on the worst connections the generated
 * placeholder stands in and nothing is downloaded.
 */
export const Artwork = memo(function Artwork({ art, seed, alt = '', sizes, priority = false, round = false, className }: ArtworkProps) {
  const level = useNetworkLevel();
  const profile = networkProfile(level);
  const small = ownImage(art?.small);
  const medium = ownImage(art?.medium);
  const large = ownImage(art?.large);
  const cached = cachedArtwork(seed);

  // The smallest cover the connection can afford; a cached full-size one is free to reuse.
  const budgeted = profile.artworkSize === 600 ? large ?? medium ?? small
    : profile.artworkSize === 300 ? medium ?? small ?? large
    : small ?? medium ?? large;
  const primary = cached ?? budgeted;
  const fullSrcSet = [small && `${small} 120w`, medium && `${medium} 300w`, large && `${large} 600w`].filter(Boolean).join(', ');
  // On a slow link the browser is told about one size only: a `srcset` would let it pick
  // the heavy one anyway, and that is the request this is trying to avoid.
  const srcSet = profile.artworkSize >= 600 ? fullSrcSet : undefined;
  const deferred = !priority && !profile.loadLazyArtwork && level === 'slow';

  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(Boolean(cached));
  const img = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(Boolean(cached) || Boolean(img.current?.complete && img.current.naturalWidth > 0));
  }, [primary, cached]);

  // A cover that starts loading on a good connection and is still in flight when the
  // connection turns bad must not keep competing with the audio: the element is dropped,
  // and the browser stops the request it has not finished yet.
  useEffect(() => {
    const element = img.current;
    if (!element || level !== 'slow' || loaded) return;
    element.removeAttribute('src');
    element.removeAttribute('srcset');
  }, [level, loaded]);

  const showImage = !failed && Boolean(primary) && !(deferred && !loaded);
  const src = showImage ? primary! : generateArtworkDataUrl(seed);
  const ready = showImage ? loaded : true;

  return (
    <div className={cn('relative aspect-square overflow-hidden bg-surface-2', round ? 'rounded-full' : 'rounded-md', className)}>
      {showImage && !ready && <div aria-hidden className="skeleton absolute inset-0 rounded-none" />}
      <img
        ref={img}
        src={src}
        srcSet={showImage && !cached ? srcSet : undefined}
        sizes={showImage && srcSet ? sizes : undefined}
        alt={alt}
        width={300}
        height={300}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        fetchPriority={priority ? 'high' : level === 'slow' ? 'low' : 'auto'}
        draggable={false}
        onLoad={(event) => {
          if (showImage && !failed) rememberArtwork(seed, event.currentTarget.currentSrc || primary || '');
          setLoaded(true);
        }}
        onError={() => (showImage ? setFailed(true) : undefined)}
        className={cn('absolute inset-0 size-full object-cover transition-opacity duration-200', ready ? 'opacity-100' : 'opacity-0')}
      />
    </div>
  );
});
