/** Device-only clearing must not delete the account's copy. */
export const syncGuard = { localOnly: false, ready: Promise.resolve(), tombstones: new Set<string>() };
