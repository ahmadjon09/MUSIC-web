import { describe, expect, it } from 'vitest';
import { MAX_DEPTH, MODAL_KINDS, makeToken, parseModals, parseToken, popModal, pushModal, stripModals, tidySearch, withModals } from '../src/modals/codec';

const TRACK = 'p0123456789abcdef';

describe('parsing one modal value', () => {
  it.each([
    ['player', 'player', []],
    ['queue', 'queue', []],
    [`track.${TRACK}`, 'track', [TRACK]],
    [`add.${TRACK}`, 'add', [TRACK]],
    ['new-playlist', 'new-playlist', []],
    [`new-playlist.${TRACK}`, 'new-playlist', [TRACK]],
    ['confirm.sign-out', 'confirm', ['sign-out']],
    ['confirm.delete-account', 'confirm', ['delete-account']],
    ['confirm.delete-playlist.pl_abc_123', 'confirm', ['delete-playlist', 'pl_abc_123']],
    ['auth.register', 'auth', ['register']],
    ['edit-profile', 'edit-profile', []],
    ['sort.title', 'sort', ['title']],
    [`share.${TRACK}`, 'share', [TRACK]],
    ['share.123.playlist', 'share', ['123', 'playlist']],
  ])('accepts %s', (token, kind, args) => {
    expect(parseToken(token)).toEqual({ kind, args, token });
  });

  it.each([
    '',
    'nonsense',
    'constructor', // an object prototype key is not a modal
    '__proto__',
    'toString',
    'track', // needs an id
    'add',
    'track.',
    'track.../etc/passwd',
    'track.a b',
    `track.${'x'.repeat(65)}`,
    'player.extra', // takes no argument
    'confirm.format-disk', // not an allowed action
    'confirm.sign-out.not valid',
    'auth.admin',
    'edit-profile.extra',
    'sort.random',
    'share.123.album', // only tracks, playlists and artists can be shared
    'x'.repeat(200),
    `track.${TRACK}.extra`,
  ])('rejects %j', (token) => {
    expect(parseToken(token)).toBeNull();
  });

  it('knows every kind it can open', () => {
    expect(MODAL_KINDS).toEqual(expect.arrayContaining(['player', 'queue', 'lyrics', 'track', 'add', 'auth', 'edit-profile', 'search', 'theme', 'speed', 'install', 'image', 'share']));
  });

  it('builds tokens that parse back to themselves', () => {
    expect(parseToken(makeToken('track', TRACK))?.token).toBe(`track.${TRACK}`);
    expect(makeToken('new-playlist', undefined)).toBe('new-playlist');
    expect(makeToken('confirm', 'delete-playlist', 'pl_x')).toBe('confirm.delete-playlist.pl_x');
  });
});

describe('the modal stack in a query string', () => {
  it('reads stacked modals bottom first, and ignores other parameters', () => {
    const stack = parseModals(`?tab=likes&modal=player&modal=track.${TRACK}&q=lofi`);
    expect(stack.map((m) => m.token)).toEqual(['player', `track.${TRACK}`]);
  });

  it('drops invalid values and keeps the valid ones around them', () => {
    expect(parseModals('?modal=bogus&modal=queue&modal=track&modal=lyrics').map((m) => m.token)).toEqual(['queue', 'lyrics']);
  });

  it('refuses a link that tries to stack the screen deeper than any real flow', () => {
    const search = '?' + Array.from({ length: 20 }, () => 'modal=queue&modal=player').join('&');
    expect(parseModals(search).length).toBeLessThanOrEqual(MAX_DEPTH);
  });

  it('treats the same sheet twice in a row as one', () => {
    expect(parseModals('?modal=queue&modal=queue').map((m) => m.token)).toEqual(['queue']);
  });

  it('pushes and pops without disturbing other parameters', () => {
    let search = '?tab=likes&q=lo%20fi';
    search = pushModal(search, 'player');
    search = pushModal(search, `track.${TRACK}`);
    expect(parseModals(search).map((m) => m.token)).toEqual(['player', `track.${TRACK}`]);
    expect(new URLSearchParams(search).get('q')).toBe('lo fi');
    search = popModal(search);
    expect(parseModals(search).map((m) => m.token)).toEqual(['player']);
    search = popModal(search);
    expect(search).toBe('?tab=likes&q=lo+fi');
    expect(popModal(search)).toBe(search); // popping an empty stack is a no-op
  });

  it('refuses to push something invalid', () => {
    expect(pushModal('?a=1', 'nonsense')).toBe('?a=1');
    expect(pushModal('', 'track')).toBe('');
  });

  it('strips every modal and returns an empty string when nothing else is left', () => {
    expect(stripModals('?modal=player&modal=queue')).toBe('');
    expect(stripModals('?x=1&modal=player')).toBe('?x=1');
  });

  it('round-trips through withModals', () => {
    const entries = parseModals(`?modal=player&modal=add.${TRACK}`);
    expect(withModals('?x=1', entries)).toBe(`?x=1&modal=player&modal=add.${TRACK}`);
  });
});

describe('tidying a link that carries junk', () => {
  it('returns null when there is nothing to fix', () => {
    expect(tidySearch('')).toBeNull();
    expect(tidySearch('?q=a')).toBeNull();
    expect(tidySearch('?modal=queue')).toBeNull();
  });

  it('cleans invalid modals out of the address', () => {
    expect(tidySearch('?modal=bogus')).toBe('');
    expect(tidySearch('?q=a&modal=track&modal=queue')).toBe('?q=a&modal=queue');
  });

  it('collapses an immediate repeat', () => {
    expect(tidySearch('?modal=queue&modal=queue')).toBe('?modal=queue');
  });
});
