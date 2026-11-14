import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/**
 * What a screen may say about a failure. Raw error text never reaches the UI: it can
 * carry addresses, codes or stack fragments, and a listener cannot act on any of them.
 * Every failure maps to one of these few sentences instead.
 */
export type Trouble = 'offline' | 'busy' | 'waking' | 'missing' | 'generic';

export function troubleOf(error: unknown): Trouble {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  if (error instanceof ApiError) {
    if (error.status === 0 || error.code === 'network_error') return 'offline';
    if (error.status === 404) return 'missing';
    if (error.status === 429) return 'busy';
    if (error.status >= 500) return 'waking';
  }
  return 'generic';
}

export const TROUBLE_COPY: Record<Trouble, { title: string; body: string }> = {
  offline: { title: "You're offline", body: 'Check your connection. Your library and saved music are still here.' },
  busy: { title: 'Easy there', body: 'That was a lot at once. Give it a moment and try again.' },
  waking: { title: 'Warming up', body: 'The music service is waking up. This usually takes a few seconds.' },
  missing: { title: 'Nothing here', body: "We couldn't find that. It may have moved or been removed." },
  generic: { title: 'Off-beat', body: 'Something went wrong on our side. Try again in a moment.' },
};

function shouldRetry(failures: number, error: unknown): boolean {
  if (failures >= 2) return false;
  if (error instanceof ApiError) {
    // A 4xx is an answer, not a hiccup. Asking again changes nothing.
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return false;
  }
  return true;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 30 * 60_000,
        retry: shouldRetry,
        retryDelay: (attempt) => Math.min(4000, 600 * 2 ** attempt),
        // A phone wakes up all the time; refetching on every focus would be noise and data.
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
        // Show what we have while offline instead of erroring at once.
        networkMode: 'offlineFirst',
      },
    },
  });
}

export const queryClient = createQueryClient();
