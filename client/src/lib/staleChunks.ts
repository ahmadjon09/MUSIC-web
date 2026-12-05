/**
 * After a deploy, a tab that stayed open may ask for a script chunk that no longer exists.
 * Reload once to pick up the new build; the guard stops a broken deploy from looping.
 */
function reloadOnce(): void {
  try {
    const last = Number(sessionStorage.getItem('auralis.reload') ?? 0);
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem('auralis.reload', String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
}

export function recoverFromStaleChunks(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    reloadOnce();
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as { name?: string; message?: string } | null;
    const message = String(reason?.message ?? '');
    if (
      reason?.name === 'ChunkLoadError' ||
      /Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i.test(message)
    ) {
      event.preventDefault();
      reloadOnce();
    }
  });
}
