import assert from 'node:assert/strict';
import test from 'node:test';
import { geometry } from '../src/core/layout';

test('tall narrow phones keep two columns, tight padding and no rail', () => {
  const g = geometry(320, 900, 1);
  assert.equal(g.narrow, true);
  assert.equal(g.rail, false);
  assert.equal(g.pad, 12);
  assert.equal(g.columns, 2);
  assert.ok(g.heroHeight <= 340);
  assert.ok(g.artwork >= 160 && g.artwork <= 432);
  assert.ok(g.card > 100 && g.card < g.content);
});

test('large phones scale columns without overflow', () => {
  for (const width of [360, 390, 412, 448]) {
    const g = geometry(width, Math.round(width * 2.1), 1);
    assert.equal(g.rail, false);
    assert.ok(g.card * g.columns + 14 * (g.columns - 1) <= g.content + (width < 620 ? 20 : 0), `${width}px cards fit`);
    assert.ok(g.artwork > 0 && g.artwork <= width);
  }
});

test('tablets get the side rail and more artwork', () => {
  const portrait = geometry(800, 1280, 1);
  assert.equal(portrait.rail, true);
  assert.equal(portrait.side, 76);
  assert.equal(portrait.page, 724, 'the rail takes space without overflow');
  const tablet = geometry(1280, 800, 1);
  assert.equal(tablet.side, 222);
  assert.equal(tablet.columns, 6);
  assert.equal(tablet.splitPlayer, true);
  assert.ok(tablet.artwork <= 460);
});

test('landscape phones split the player instead of cropping it', () => {
  const g = geometry(740, 360, 1);
  assert.equal(g.short, true);
  assert.equal(g.rail, true);
  assert.equal(g.splitPlayer, true);
  const compact = geometry(640, 320, 1);
  assert.equal(compact.rail, true);
  assert.equal(compact.splitPlayer, true);
});

test('large font scales do not force labels on narrow devices', () => {
  assert.equal(geometry(320, 800, 1.8).labels, false);
  assert.equal(geometry(412, 900, 1).labels, true);
});
