import { describe, expect, it } from 'vitest';
import { ownImage, sanitizeTrack } from '../src/lib/sanitize';

const base = {
  id: 'p0123456789abcdef',
  title: 'Song',
  artist: { id: 'q1', username: 'Artist', permalink: 'artist', avatar_url: '/api/v1/art/artist/q1?s=sm', verified: false },
  artwork: { small: '/api/v1/art/p1?s=sm', medium: '/api/v1/art/p1?s=md', large: '/api/v1/art/p1?s=lg', crop: null },
  duration_ms: 1000,
};

describe('sanitizeTrack', () => {
  it('keeps our own image paths', () => {
    const out = sanitizeTrack(base)!;
    expect(out.artwork.medium).toBe('/api/v1/art/p1?s=md');
    expect(out.artist.avatar_url).toBe('/api/v1/art/artist/q1?s=sm');
  });

  it('drops absolute addresses saved by an older version, so no third-party host is contacted', () => {
    const old = {
      ...base,
      artwork: { small: 'https://i1.cdn.example.test/a-t120x120.jpg', medium: '//cdn.example.test/a.jpg', large: 'http://cdn.example.test/a.jpg', crop: null },
      artist: { ...base.artist, avatar_url: 'https://cdn.example.test/avatar.jpg' },
      permalink_url: 'https://catalogue.example.test/artist/song',
      waveform_url: 'https://wave.example.test/x.json',
    };
    const out = sanitizeTrack(old)!;
    expect(out.artwork).toEqual({ small: null, medium: null, large: null, crop: null });
    expect(out.artist.avatar_url).toBeNull();
    expect(out.permalink_url).toBe('');
    expect(out.waveform_url).toBeNull();
    expect(JSON.stringify(out)).not.toContain('example.test');
  });

  it('keeps generated data addresses and hosted imgbb URLs', () => {
    expect(ownImage('data:image/svg+xml;utf8,%3Csvg')).toMatch(/^data:/);
    expect(ownImage('https://i.ibb.co/abc123/cover.jpg')).toBe('https://i.ibb.co/abc123/cover.jpg');
    expect(ownImage('https://ibb.co/abc123')).toBe('https://ibb.co/abc123');
    expect(ownImage('/api/v1/dm/media/xyz')).toBe('/api/v1/dm/media/xyz');
    expect(ownImage('https://evil.example.test/cover.jpg')).toBeNull();
  });

  it.each([null, undefined, 'x', 3, {}, { id: 1 }, { id: 'a', title: 'b' }])('rejects what is not a track: %j', (value) => {
    expect(sanitizeTrack(value)).toBeNull();
  });

  it('does not mutate its input', () => {
    const input = { ...base, artwork: { ...base.artwork, small: 'https://cdn.example.test/a.jpg' } };
    sanitizeTrack(input);
    expect(input.artwork.small).toBe('https://cdn.example.test/a.jpg');
  });
});
