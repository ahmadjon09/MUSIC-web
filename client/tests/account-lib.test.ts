import { describe, expect, it } from 'vitest';
import {
  cleanDisplayName,
  displayNameFromEmail,
  initialsOf,
  isEmail,
  isValidDisplayName,
  MAX_DISPLAY_NAME,
  randomAvatarSeed,
  seedFromAvatarUrl,
} from '../src/lib/account';

// Every expectation below is what the server's own display_name_from_email returns.
describe('the name shown for an account', () => {
  it.each([
    ['ada.lovelace@example.com', 'ada.lovelace'],
    ['alex.k+news@example.com', 'alex.k'], // a +tag is not part of a name
    ['  Zarina@example.com ', 'Zarina'],
    ['_-sevinch-_@example.com', 'sevinch'], // separators at the edges are trimmed
    ['+tagonly@example.com', '+tagonly'], // nothing before the plus: the whole local part is kept, plus included
    ['x+y+z@e.co', 'x'],
    ['.@e.co', 'listener'],
    ['Ünal.Öz@e.co', 'Ünal.Öz'],
    ['a'.repeat(60) + '@example.com', 'a'.repeat(32)],
    ['@example.com', 'listener'],
    ['', 'listener'],
  ])('%s → %s', (email, name) => {
    expect(displayNameFromEmail(email)).toBe(name);
  });
});

describe('what counts as an email while typing', () => {
  it.each(['a@b.co', 'ada.lovelace+x@example.com', ' spaced@example.com '])('accepts %j', (v) => expect(isEmail(v)).toBe(true));
  it.each(['', 'ada', 'ada@', '@example.com', 'ada@example', 'a b@example.com', 'ada@example.c', `${'a'.repeat(250)}@b.co`])('rejects %j', (v) => expect(isEmail(v)).toBe(false));
});

describe('avatar placeholder letters', () => {
  it.each([['ada.lovelace', 'AL'], ['zarina', 'Z'], ['', '♪'], ['__', '♪'], ['amir and the dunes', 'AA']])('%j → %s', (name, letters) => {
    expect(initialsOf(name)).toBe(letters);
  });
});

describe('editing display name and avatar seed helpers', () => {
  it('normalises whitespace and strips control characters', () => {
    expect(cleanDisplayName('  Ada   Lovelace\n ')).toBe('Ada Lovelace');
    expect(isValidDisplayName('Ada Lovelace')).toBe(true);
    expect(isValidDisplayName('   ')).toBe(false);
    expect(isValidDisplayName('a'.repeat(MAX_DISPLAY_NAME + 1))).toBe(false);
  });

  it('generates 64-char hex avatar seeds and extracts them from URLs', () => {
    const seed = randomAvatarSeed();
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    expect(seedFromAvatarUrl(`https://api.example.test/api/v1/avatar/${seed}.svg`)).toBe(seed);
    expect(seedFromAvatarUrl('/api/v1/avatar/not-a-seed.svg')).toBeNull();
  });
});
