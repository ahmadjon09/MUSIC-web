/**
 * Tidy what an earlier version of the app left in the browser.
 *
 * Cached track pages and the saved "picked for you" shelf from before this version hold
 * absolute image addresses on other hosts. The library, queue and snapshots are cleaned
 * as they are read (see sanitize.ts); the stale cache entries are simply removed.
 * Safe to run on every launch: it only deletes keys that no longer mean anything.
 */
const STALE_PREFIXES = ['auralis.sidebar'];

export function migrateLegacyStorage(storage: Storage = localStorage): number {
  let removed = 0;
  try {
    for (const key of Object.keys(storage)) {
      const staleTrack = key.startsWith('auralis.track.') && !key.startsWith('auralis.track.v2.');
      const stalePicks = key === 'auralis.picks.v1';
      if (staleTrack || stalePicks || STALE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        storage.removeItem(key);
        removed += 1;
      }
    }
  } catch {
    /* storage unavailable */
  }
  return removed;
}
