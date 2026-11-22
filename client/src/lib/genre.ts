/**
 * Catalogue genre labels are free text ("Hip-hop", "R&B", "Drum & Bass"),
 * the API's genre pages use fixed slugs. This maps one to the other, so
 * the library can say "you keep playing hip-hop" without guessing.
 */

export const GENRE_SLUGS = [
  'uzbek',
  'pop',
  'lofi',
  'house',
  'techno',
  'hiphop',
  'electronic',
  'ambient',
  'chill',
  'jazz',
  'synthwave',
  'rock',
  'rnb',
  'drum-and-bass',
] as const;

export type GenreSlug = (typeof GENRE_SLUGS)[number];

const ALIASES: Record<GenreSlug, string[]> = {
  uzbek: ['uzbek', 'uzbekistan', 'o‘zbek', "o'zbek", 'узбек'],
  pop: ['pop', 'pop music'],
  lofi: ['lo-fi', 'lofi', 'lo fi', 'chillhop', 'study beats'],
  house: ['house', 'deep house', 'tech house', 'afro house'],
  techno: ['techno', 'acid', 'minimal'],
  hiphop: ['hip hop', 'hip-hop', 'hiphop', 'rap', 'trap', 'drill'],
  electronic: ['electronic', 'electronica', 'edm', 'idm', 'bass'],
  ambient: ['ambient', 'drone', 'soundscape'],
  chill: ['chill', 'downtempo', 'chillout', 'chill out'],
  jazz: ['jazz', 'nu jazz', 'bebop'],
  synthwave: ['synthwave', 'synthpop', 'retrowave', 'outrun'],
  rock: ['rock', 'indie', 'alternative', 'metal', 'punk', 'shoegaze'],
  rnb: ['r&b', 'rnb', 'soul', 'neo soul', 'neo-soul'],
  'drum-and-bass': ['drum & bass', 'drum and bass', 'drumandbass', 'dnb', 'jungle'],
};

function normalise(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The closest genre page for a free-text genre, or null when nothing fits. */
export function genreSlugFor(label: string | null | undefined): GenreSlug | null {
  if (!label) return null;
  const needle = normalise(label);
  if (!needle) return null;
  for (const slug of GENRE_SLUGS) {
    if (needle === slug) return slug;
    if (ALIASES[slug].some((alias) => needle === alias)) return slug;
  }
  // "Deep House / Tech House" and friends: fall back to a substring match, but
  // only when exactly one slug claims it.
  const loose = GENRE_SLUGS.filter(
    (slug) => needle.includes(slug) || ALIASES[slug].some((alias) => needle.includes(alias)),
  );
  return loose.length === 1 ? loose[0]! : null;
}

/**
 * Rank the genres a listener actually returns to. Recent plays count for less
 * than likes: a like is a deliberate signal, a play might have been the radio
 * continuing on its own.
 */
export function topGenres(
  likedGenres: (string | null | undefined)[],
  playedGenres: (string | null | undefined)[],
  limit = 3,
): GenreSlug[] {
  const score = new Map<GenreSlug, number>();
  const bump = (label: string | null | undefined, weight: number) => {
    const slug = genreSlugFor(label);
    if (!slug) return;
    score.set(slug, (score.get(slug) ?? 0) + weight);
  };
  for (const label of likedGenres) bump(label, 2);
  for (const label of playedGenres) bump(label, 1);
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([slug]) => slug);
}
