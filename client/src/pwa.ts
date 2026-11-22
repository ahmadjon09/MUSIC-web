import { t } from './lib/i18n';
import { toast } from './stores/toast';

/**
 * Register the service worker and tell the listener when something changed.
 *
 * A new version never replaces the running one on its own: a page that reloads under a
 * playing song is worse than an old version for a few more minutes. It waits, and the
 * listener is offered an Update button.
 *
 * Production only: in development the worker would cache the very files being edited.
 */
export async function registerServiceWorker(): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    const { registerSW } = await import('virtual:pwa-register');
    const update = registerSW({
      onNeedRefresh() {
        toast.info('A new version of Auralis is ready', { duration: 20_000, action: { label: t("Update"), run: () => void update(true) } });
      },
      onOfflineReady() {
        toast.success(t("Ready to use offline"));
      },
      onRegisterError() {
        /* no worker: the app works, only without offline support */
      },
    });
  } catch {
    /* the virtual module is absent in test and non-PWA builds */
  }
}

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
