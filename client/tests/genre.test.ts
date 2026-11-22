import { describe, expect, it } from 'vitest';
import { genreSlugFor, topGenres } from '../src/lib/genre';

describe('genre mapping', () => {
  it('maps the labels the catalogue actually returns', () => {
    expect(genreSlugFor('O‘zbek')).toBe('uzbek');
    expect(genreSlugFor('Pop music')).toBe('pop');
    expect(genreSlugFor('Hip-hop')).toBe('hiphop');
    expect(genreSlugFor('Hip Hop')).toBe('hiphop');
    expect(genreSlugFor('R&B')).toBe('rnb');
    expect(genreSlugFor('Drum & Bass')).toBe('drum-and-bass');
    expect(genreSlugFor('Lo-Fi')).toBe('lofi');
    expect(genreSlugFor('Deep House')).toBe('house');
  });

  it('says nothing when it does not know', () => {
    expect(genreSlugFor(null)).toBeNull();
    expect(genreSlugFor('')).toBeNull();
    expect(genreSlugFor('Field Recording')).toBeNull();
  });
});

describe('top genres', () => {
  it('weights likes above plays', () => {
    const ranked = topGenres(['Techno'], ['Ambient', 'Ambient', 'Ambient']);
    expect(ranked[0]).toBe('ambient');
    expect(ranked).toContain('techno');
  });

  it('returns at most three slugs, in score order', () => {
    const ranked = topGenres(['House', 'House', 'Jazz'], ['Ambient', 'Techno'], 3);
    expect(ranked).toHaveLength(3);
    expect(ranked[0]).toBe('house');
  });

  it('drops unknown genres instead of inventing one', () => {
    expect(topGenres(['Field Recording'], ['ASMR'])).toEqual([]);
  });
});
