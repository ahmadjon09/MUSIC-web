/**
 * Utilities for track artwork fallback and procedural placeholder generation.
 */

export const DEFAULT_ARTWORK = '/default-artwork.svg';

const PALETTES: [string, string][] = [
  ['#e8a33d', '#9e6216'],
  ['#e05638', '#7c1c0a'],
  ['#3b82f6', '#1e3a8a'],
  ['#10b981', '#064e3b'],
  ['#8b5cf6', '#4c1d95'],
  ['#ec4899', '#831843'],
  ['#14b8a6', '#134e4a'],
  ['#f59e0b', '#78350f'],
];

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

/**
 * Generate a procedural artwork SVG as a data URI based on track title or ID.
 * This guarantees a unique, beautiful gradient cover even if no remote image exists.
 */
export function generateArtworkDataUrl(seed?: string): string {
  if (!seed) return DEFAULT_ARTWORK;
  const h = hashString(seed);
  const [col1, col2] = PALETTES[h % PALETTES.length]!;
  const h1 = 15 + (h % 30);
  const h2 = 30 + ((h >> 2) % 40);
  const h3 = 60 + ((h >> 4) % 35);
  const h4 = 25 + ((h >> 6) % 40);
  const h5 = 12 + ((h >> 8) % 25);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300" width="100%" height="100%">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#1e1c18"/>
        <stop offset="100%" stop-color="#100f0e"/>
      </linearGradient>
      <linearGradient id="wave" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="${col1}"/>
        <stop offset="100%" stop-color="${col2}"/>
      </linearGradient>
    </defs>
    <rect width="300" height="300" fill="url(#g)"/>
    <circle cx="150" cy="150" r="110" fill="none" stroke="#ffffff" stroke-opacity="0.04" stroke-width="1.5"/>
    <circle cx="150" cy="150" r="80" fill="none" stroke="#ffffff" stroke-opacity="0.05" stroke-width="1.5"/>
    <circle cx="150" cy="150" r="50" fill="#181614" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1.5"/>
    <g fill="none" stroke="url(#wave)" stroke-width="5" stroke-linecap="round">
      <path d="M122 ${150 - h1 / 2}v${h1}"/>
      <path d="M136 ${150 - h2 / 2}v${h2}"/>
      <path d="M150 ${150 - h3 / 2}v${h3}"/>
      <path d="M164 ${150 - h4 / 2}v${h4}"/>
      <path d="M178 ${150 - h5 / 2}v${h5}"/>
    </g>
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Handle image error by falling back to the default generated artwork.
 */
export function handleImageFallback(
  event: React.SyntheticEvent<HTMLImageElement, Event>,
  seed?: string,
): void {
  const target = event.currentTarget;
  target.onerror = null;
  target.src = seed ? generateArtworkDataUrl(seed) : DEFAULT_ARTWORK;
}
