/**
 * Which genre shelves today's visitor sees.
 *
 * The home page used to hard-code two genres, so a regular visitor saw the same
 * two rows every day while the other ten genre pages went unvisited. The
 * rotation below is deterministic per calendar day: everybody gets a coherent
 * mix, nobody gets a different page on every reload, and the result is pure, so
 * it can be reasoned about (and tested) without a server.
 *
 * Personal taste comes on top of this, in the browser: the server cannot see a
 * listener's local history.
 */

import type { Genre } from './types';

/** Genres that need a minimum amount of catalogue before they make a good shelf. */
const SKIP = new Set(['all', 'misc']);

function dayIndex(date: Date): number {
  // Days since the Unix epoch in UTC, so the rotation is the same for every
  // visitor regardless of the hour they open the page.
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
}

export interface ShelfPick extends Genre {
  /** Wording for the section heading; kept here so the page stays presentational. */
  title: string;
}

const TITLES = [
  (name: string) => `${name}, on repeat`,
  (name: string) => `A ${name.toLowerCase()} detour`,
  (name: string) => `Deep in ${name.toLowerCase()}`,
  (name: string) => `${name} for late hours`,
];

/**
 * Two genre shelves for `date`, stable for that day.
 *
 * The second pick is a fixed distance away from the first, so the pair cannot
 * collapse onto the same genre or onto two neighbouring rows of the same scene.
 */
export function dailyShelves(genres: Genre[], date: Date = new Date(), count = 2): ShelfPick[] {
  const pool = genres.filter((genre) => !SKIP.has(genre.slug));
  if (pool.length === 0) return [];
  const start = dayIndex(date) % pool.length;
  const picks: ShelfPick[] = [];
  const step = Math.max(1, Math.floor(pool.length / 2));
  for (let i = 0; i < Math.min(count, pool.length); i += 1) {
    const genre = pool[(start + i * step) % pool.length]!;
    const title = TITLES[(dayIndex(date) + i) % TITLES.length]!(genre.name);
    picks.push({ ...genre, title });
  }
  return picks;
}
