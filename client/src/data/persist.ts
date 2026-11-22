/**
 * Keep the few queries that make launch feel instant across visits.
 *
 * On the first frame after launch the home screen would otherwise be skeletons until
 * the network answers (seconds, when the API is waking up, and never, offline). The
 * charts, the genre list and the status snapshot are public and change slowly, so the
 * last answer is saved and put back before the first render. They are marked stale, so
 * a fresh answer replaces them as soon as there is one.
 *
 * Only these keys, only their first page, and never anything personal. A snapshot from
 * a build that talked to a different API origin is discarded, because the image
 * addresses inside it would point at the wrong place.
 */
import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';
import { qk } from './queries';

const STORAGE_KEY = 'auralis.cache.v1';
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 1500;

const PERSISTED: QueryKey[] = [qk.charts, qk.genres, qk.uptime];

const matches = (key: QueryKey) => PERSISTED.some((p) => p.length === key.length && p.every((part, i) => part === key[i]));

interface Saved {
  at: number;
  base: string;
  entries: { key: QueryKey; data: unknown }[];
}

function firstPageOnly(data: unknown): unknown {
  const infinite = data as Partial<InfiniteData<unknown>> | undefined;
  if (infinite && Array.isArray(infinite.pages)) {
    return { pages: infinite.pages.slice(0, 1), pageParams: (infinite.pageParams ?? []).slice(0, 1) };
  }
  return data;
}

export function restoreQueries(client: QueryClient, storage: Storage = localStorage, base = __API_BASE__): void {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Saved;
    if (!saved || saved.base !== base || typeof saved.at !== 'number' || Date.now() - saved.at > MAX_AGE_MS || !Array.isArray(saved.entries)) {
      storage.removeItem(STORAGE_KEY);
      return;
    }
    for (const entry of saved.entries) {
      if (!Array.isArray(entry.key) || !matches(entry.key)) continue;
      if (entry.key[0] === qk.uptime[0] && JSON.stringify(entry.data).includes('"synthetic":true')) continue;
      // `updatedAt` in the past: shown immediately, refreshed straight away.
      client.setQueryData(entry.key, entry.data, { updatedAt: saved.at });
    }
  } catch {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      /* nothing to remove */
    }
  }
}

export function persistQueries(client: QueryClient, storage: Storage = localStorage, base = __API_BASE__): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    const entries: Saved['entries'] = [];
    for (const query of client.getQueryCache().getAll()) {
      if (query.state.status !== 'success' || !matches(query.queryKey)) continue;
      entries.push({ key: query.queryKey, data: firstPageOnly(query.state.data) });
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), base, entries } satisfies Saved));
    } catch {
      /* storage full: launching without it is only slower */
    }
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || !matches(event.query.queryKey)) return;
    clearTimeout(timer);
    timer = setTimeout(write, WRITE_DELAY_MS);
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}
