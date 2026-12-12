import assert from 'node:assert/strict';
import test from 'node:test';
import { adjacent, shuffled } from '../src/core/queue';
import { makeTrack } from './fixtures';

const tracks = ['1', '2', '3', '4'].map(id => makeTrack(id));
const playable = (t: typeof tracks[number]) => t.playable;

test('manual next wraps around, manual previous does not stop at the start', () => {
  assert.equal(adjacent(tracks, 0, 1, 'off', false, playable), 1);
  assert.equal(adjacent(tracks, 3, 1, 'off', false, playable), 0);
  assert.equal(adjacent(tracks, 0, -1, 'off', false, playable), 3);
});

test('automatic playback stops at the end unless repeat is on', () => {
  assert.equal(adjacent(tracks, 3, 1, 'off', true, playable), -1);
  assert.equal(adjacent(tracks, 3, 1, 'all', true, playable), 0);
  assert.equal(adjacent(tracks, 2, 1, 'one', true, playable), 2);
});

test('unplayable tracks are skipped in both directions', () => {
  const mixed = tracks.map((track, index) => ({ ...track, playable: index !== 1 }));
  assert.equal(adjacent(mixed, 0, 1, 'off', false, playable), 2);
  assert.equal(adjacent(mixed, 2, -1, 'off', false, playable), 0);
  assert.equal(adjacent([{ ...tracks[0], playable: false }], 0, 1, 'all', true, playable), -1);
});

test('shuffle keeps the picked track first and every track exactly once', () => {
  const result = shuffled(tracks, tracks[2]);
  assert.equal(result[0].id, '3');
  assert.deepEqual(result.map(t => t.id).sort(), ['1', '2', '3', '4']);
});
