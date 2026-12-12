import assert from 'node:assert/strict';
import test from 'node:test';
import { LISTEN_URL, isListenUrl } from '../src/core/intents';

test('only the listen deep link starts recognition', () => {
  assert.ok(isListenUrl(LISTEN_URL));
  assert.ok(isListenUrl('kyum://listen/'));
  assert.ok(isListenUrl('kyum://listen?source=tile'));
  for (const url of ['kyum://listen-now', 'https://kyum.uz/listen', 'kyum://player/123', '', null, undefined]) {
    assert.equal(isListenUrl(url), false, String(url));
  }
});
