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
