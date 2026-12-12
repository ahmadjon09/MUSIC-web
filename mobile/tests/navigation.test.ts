import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { back, closeSheets, collection, go, open, replaceSheet, useNav } from '../src/core/navigation';
import { makeTrack } from './fixtures';

beforeEach(() => useNav.setState({ pages: [{ tab: 'Home' }], sheets: [] }));

test('tabs replace the stack and details push', () => {
  go({ tab: 'Search' });
  go({ tab: 'Library', shelf: 'Downloads' });
  assert.equal(useNav.getState().pages.length, 3, 'switching tabs keeps a back path');
  go({ tab: 'Library', shelf: 'Downloads' });
  assert.equal(useNav.getState().pages.length, 3, 'same tab is replaced, not stacked');
  go({ tab: 'Search', list: { title: 'Charts', path: '/charts' } });
  assert.equal(useNav.getState().pages.length, 4, 'a collection is a detail page');
  collection('Charts', '/charts');
  assert.equal(useNav.getState().pages.at(-1)!.tab, 'Search');
});

test('home clears the stack; back pops pages and sheets in order', () => {
  go({ tab: 'Library' });
  go({ tab: 'Profile' });
  go({ tab: 'Home' });
  assert.equal(useNav.getState().pages.length, 1);
  go({ tab: 'Search' });
  open({ kind: 'song', track: makeTrack('1') });
  open({ kind: 'add', track: makeTrack('2') });
  assert.equal(useNav.getState().sheets.length, 2);
  assert.equal(back(), true);
  assert.equal(useNav.getState().sheets.length, 1);
  assert.equal(back(), true);
  assert.equal(useNav.getState().sheets.length, 0);
  assert.equal(back(), true);
  assert.equal(useNav.getState().pages.at(-1)!.tab, 'Home');
  assert.equal(back(), false, 'back leaves the app at the root');
});

test('sheets can be replaced without growing the stack, and all close at once', () => {
  open({ kind: 'queue' });
  replaceSheet({ kind: 'lyrics' });
  assert.deepEqual(useNav.getState().sheets.map(s => s.kind), ['lyrics']);
  open({ kind: 'player' });
  closeSheets();
  assert.equal(useNav.getState().sheets.length, 0);
});

test('navigation clears open sheets', () => {
  open({ kind: 'player' });
  go({ tab: 'Library' });
  assert.equal(useNav.getState().sheets.length, 0);
});
