import { describe, expect, it } from 'vitest';
import { dailyShelves } from '../src/lib/shelves';
import type { Genre } from '../src/lib/types';

const genres: Genre[] = [
  { slug: 'lofi', name: 'Lo-fi', blurb: '' },
  { slug: 'house', name: 'House', blurb: '' },
  { slug: 'techno', name: 'Techno', blurb: '' },
  { slug: 'hiphop', name: 'Hip-hop', blurb: '' },
  { slug: 'ambient', name: 'Ambient', blurb: '' },
  { slug: 'jazz', name: 'Jazz', blurb: '' },
];

describe('dailyShelves', () => {
  it('is stable for a whole calendar day', () => {
    const morning = dailyShelves(genres, new Date('2026-11-10T06:00:00Z'));
    const night = dailyShelves(genres, new Date('2026-11-10T23:59:00Z'));
    expect(morning.map((pick) => pick.slug)).toEqual(night.map((pick) => pick.slug));
  });

  it('moves on to other genres the next day', () => {
    const today = dailyShelves(genres, new Date('2026-11-10T12:00:00Z'));
    const tomorrow = dailyShelves(genres, new Date('2026-11-11T12:00:00Z'));
    expect(today[0]!.slug).not.toBe(tomorrow[0]!.slug);
  });

  it('never repeats a genre inside one day', () => {
    for (let day = 1; day <= 28; day += 1) {
      const picks = dailyShelves(genres, new Date(Date.UTC(2026, 0, day)));
      expect(new Set(picks.map((pick) => pick.slug)).size).toBe(picks.length);
    }
  });

  it('copes with an empty or tiny catalogue', () => {
    expect(dailyShelves([], new Date())).toEqual([]);
    const one = dailyShelves([genres[0]!], new Date('2026-11-10T12:00:00Z'));
    expect(one).toHaveLength(1);
    expect(one[0]!.title).toContain('Lo-fi');
  });

  it('carries a heading for every pick', () => {
    const picks = dailyShelves(genres, new Date('2026-11-10T12:00:00Z'));
    expect(picks).toHaveLength(2);
    for (const pick of picks) expect(pick.title.length).toBeGreaterThan(3);
  });
});
