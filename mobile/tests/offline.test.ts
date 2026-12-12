import assert from 'node:assert/strict';
import test from 'node:test';
import { checkAudio, isFileKey, maxBytes, playbackSource, reconcileFiles } from '../src/core/offline';
import { makeTrack } from './fixtures';

const mp3 = new Uint8Array([0xff, 0xfb, 0x90]);
const id3 = new Uint8Array([0x49, 0x44, 0x33]);
const html = new Uint8Array([0x3c, 0x21, 0x44]);
const key = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('only complete, real audio files are accepted', () => {
  assert.doesNotThrow(() => checkAudio(2048, 2048, mp3));
  assert.doesNotThrow(() => checkAudio(2048, 0, id3));
  assert.throws(() => checkAudio(2048, 2048, html));
  assert.throws(() => checkAudio(700, 0, mp3));
  assert.throws(() => checkAudio(maxBytes + 1, 0, mp3));
  assert.throws(() => checkAudio(2048, 4096, mp3));
});

test('download keys are UUID filenames only', () => {
  assert.ok(isFileKey(key));
  assert.ok(!isFileKey('../../secret'));
  assert.ok(!isFileKey(key.toUpperCase()));
});

test('reconciliation drops missing, truncated and foreign entries', async () => {
  const track = makeTrack('1');
  const entry = { track, key, bytes: 2048, at: 1 };
  const result = await reconcileFiles({ '1': entry, '2': { ...entry, bytes: -1 } }, async e => e.bytes === 2048);
  assert.deepEqual(Object.keys(result), ['1']);
});

test('playback prefers a local file, streams only when online, and fails offline', async () => {
  const track = makeTrack('1');
  const entry = { track, key, bytes: 2048, at: 1 };
  const local = async () => ({ uri: 'file:///music.mp3' });
  const remote = async () => 'https://api/stream/1?sig=x';
  assert.deepEqual(await playbackSource(track, { '1': entry }, false, local, remote), { uri: 'file:///music.mp3' });
  assert.deepEqual(await playbackSource(makeTrack('2'), { '1': entry }, true, local, remote), { uri: 'https://api/stream/1?sig=x' });
  await assert.rejects(playbackSource(track, {}, false, local, remote), /not_downloaded/);
});
