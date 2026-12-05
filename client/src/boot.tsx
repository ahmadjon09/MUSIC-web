import { initAccountSync } from './lib/accountSync';
import { App } from './app/App';
import { ErrorBoundary } from './app/ErrorBoundary';
import { restoreQueries, persistQueries } from './data/persist';
import { captureInstallPrompt } from './lib/install';
import { migrateLegacyStorage } from './lib/migrate';
import { queryClient } from './lib/query';
import { recoverFromStaleChunks } from './lib/staleChunks';
import { structureModalHistory } from './modals/history';
import { useAccount } from './stores/account';
import { useLibrary } from './stores/library';
import { initTheme } from './theme';

let booted = false;

/**
 * Everything that must be true before the first client render, in order:
 * the right palette, clean storage, the library and account the listener left behind,
 * the last launch screen from the cache, and a history stack that makes Back work if
 * the page was opened on a link that already has a modal in it.
 */
export function bootBrowserRuntime(): void {
  if (booted || typeof window === 'undefined' || typeof document === 'undefined') return;
  booted = true;

  recoverFromStaleChunks();
  initTheme();
  migrateLegacyStorage();
  useLibrary.getState().hydrate();
  useAccount.getState().hydrate();
  initAccountSync();
  restoreQueries(queryClient);
  persistQueries(queryClient);
  captureInstallPrompt();
  structureModalHistory(window.history, window.location);

  if (window.matchMedia('(pointer: coarse) and (max-width: 900px)').matches) {
    const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
    void orientation?.lock?.('portrait-primary')?.catch(() => undefined);
  }
}

export function RootApp() {
  bootBrowserRuntime();
  return (
    <ErrorBoundary resetKey="root">
      <App />
    </ErrorBoundary>
  );
}
