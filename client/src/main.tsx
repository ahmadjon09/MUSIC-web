import { initAccountSync } from './lib/accountSync';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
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

/*
 * Everything that must be true before the first render, in order:
 * the right palette, clean storage, the library and account the listener left behind,
 * the last launch screen from the cache, and a history stack that makes Back work if
 * the page was opened on a link that already has a modal in it.
 */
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

// Native app-like mobile behavior: block pinch-zoom gestures and lock portrait on mobile where supported.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const preventZoom = (event: Event) => event.preventDefault();
  document.addEventListener('gesturestart', preventZoom, { passive: false });
  document.addEventListener('gesturechange', preventZoom, { passive: false });
  document.addEventListener('gestureend', preventZoom, { passive: false });
  document.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length > 1) event.preventDefault();
    },
    { passive: false },
  );
  if (window.matchMedia('(pointer: coarse) and (max-width: 900px)').matches) {
    const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
    void orientation?.lock?.('portrait-primary')?.catch(() => undefined);
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary resetKey="root">
    <App />
  </ErrorBoundary>,
);
