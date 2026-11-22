/** Generated cover shared by every missing-artwork state. */
export const DEFAULT_ARTWORK = '/default-track.jpg';

export function generateArtworkDataUrl(_seed?: string): string {
  return DEFAULT_ARTWORK;
}

export function handleImageFallback(event: React.SyntheticEvent<HTMLImageElement, Event>, _seed?: string): void {
  const target = event.currentTarget;
  target.onerror = null;
  target.removeAttribute('srcset');
  target.src = DEFAULT_ARTWORK;
}
