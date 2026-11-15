import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { engine } from '../audio/engine';
import { preloadModal, COMMON_MODALS } from '../modals/registry';
import { queryClient } from '../lib/query';
import { shouldSaveData } from '../lib/data-saver';
import { installPlayerPersistence } from '../stores/player';
import { ErrorBoundary } from './ErrorBoundary';
import { routes, preloadLikelyRoutes } from './routes';
import { Shell } from './Shell';
import { RouteError } from './RouteError';

/**
 * The application: data layer, router, and the one audio engine. Everything it needs at
 * startup has already been prepared by main.tsx (theme, stored library and account,
 * history structuring), so the first render is the real one.
 */
export function App() {
  const router = useMemo(() => createBrowserRouter(routes(Shell, <RouteError />)), []);

  useEffect(() => {
    engine.mount();
    const stopSaving = installPlayerPersistence();
    if (!shouldSaveData()) {
      preloadLikelyRoutes();
      const warm = () => { if (!shouldSaveData()) COMMON_MODALS.forEach(preloadModal); };
      if ('requestIdleCallback' in window) window.requestIdleCallback(warm, { timeout: 5000 });
      else setTimeout(warm, 3000);
    }
    return () => {
      stopSaving();
      engine.unmount();
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary resetKey="app">
        <RouterProvider router={router} />
      </ErrorBoundary>
    </QueryClientProvider>
  );
}
