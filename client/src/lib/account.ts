/**
 * Client-side mirrors of the account rules the server enforces, used only to give
 * feedback while typing. The server stays the authority: nothing here is trusted
 * for anything but a friendlier form.
 */

/** Same shape the server accepts: something@something.tld, no spaces, at most 254 characters. */
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const isEmail = (value: string): boolean => value.trim().length <= 254 && EMAIL.test(value.trim());

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;
export const MAX_DISPLAY_NAME = 48;

const AVATAR_SEED_PATH = /\/api\/v1\/avatar\/([0-9a-f]{16,64})\.svg(?:$|[?#])/i;

/** Collapse whitespace and trim edges, mirroring the server's `normalise_display_name`. */
export function cleanDisplayName(value: string): string {
  return value.replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
}

export function isValidDisplayName(value: string): boolean {
  const clean = cleanDisplayName(value);
  return clean.length >= 1 && clean.length <= MAX_DISPLAY_NAME;
}

/** Generate a fresh 64-char hex seed for `/api/v1/avatar/{seed}.svg`. */
export function randomAvatarSeed(): string {
  const bytes = new Uint8Array(32);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Extract the hex seed from a `/api/v1/avatar/<seed>.svg` URL, or null. */
export function seedFromAvatarUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = AVATAR_SEED_PATH.exec(url);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * The name an account will show: the part of the email before the `@` (and before any
 * `+tag`), trimmed of separators, at most 32 characters. This is the server's rule
 * (`display_name_from_email`), repeated so the form can say "You'll appear as ada".
 */
export function displayNameFromEmail(email: string): string {
  const local = email.trim().split('@', 1)[0] ?? '';
  const base = (local.split('+', 1)[0] || local).replace(/^[ .\-_]+|[ .\-_]+$/g, '').slice(0, 32);
  return base || 'listener';
}

/** One or two letters for an avatar placeholder before the account's own avatar loads. */
export function initialsOf(name: string): string {
  const letters = name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase());
  return letters.join('') || '♪';
}
