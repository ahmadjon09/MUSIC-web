import assert from 'node:assert/strict';
import test from 'node:test';
import { isId, isOwner, isPlaylist, megabytes, time, uniqueTracks } from '../src/core/model';
import { makeTrack } from './fixtures';

test('formats durations without negative or fractional output', () => {
  assert.equal(time(0), '0:00');
  assert.equal(time(61.9), '1:01');
  assert.equal(time(-4), '0:00');
  assert.equal(time(Number.NaN), '0:00');
  assert.equal(megabytes(5 * 1048576), '5.0 MB');
});

test('accepts only API track and account identifiers', () => {
  assert.ok(isId('1'));
  assert.ok(isId('12345678901234567890'));
  assert.ok(isId('p0123456789abcdef'));
  assert.ok(!isId('p0123'));
  assert.ok(!isId('0x12'));
  assert.ok(isOwner('guest'));
  assert.ok(isOwner('a_b-1'));
  assert.ok(!isOwner('a/b'));
});

test('drops malformed and duplicate tracks instead of rendering them', () => {
  const good = makeTrack('1');
  const broken = { ...good, id: '2', playable: 'yes' } as unknown as typeof good;
  const noArtist = { ...good, id: '3', artist: undefined } as unknown as typeof good;
  const tracks = uniqueTracks([good, broken, noArtist, { ...good }, makeTrack('4')]);
  assert.deepEqual(tracks.map(t => t.id), ['1', '4']);
});

test('validates a locally stored playlist', () => {
  const base = { id: 'pl_123', name: 'Night', trackIds: ['1'], createdAt: 1, updatedAt: 2 };
  assert.ok(isPlaylist(base));
  assert.ok(!isPlaylist({ ...base, id: 'pl_' }));
  assert.ok(!isPlaylist({ ...base, trackIds: ['../x'] }));
});
