/**
 * After a deploy, a tab that stayed open may ask for a script that no longer exists.
 * Reload once to pick up the new build; the guard stops a broken deploy from looping.
 */
export function recoverFromStaleChunks(): void {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    const last = Number(sessionStorage.getItem('auralis.reload') ?? 0);
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem('auralis.reload', String(Date.now()));
    window.location.reload();
  });
}
