/**
 * Giving modals a real history stack.
 *
 * Opening a modal inside the app pushes an entry, so Back pops it. Landing on a URL
 * that already contains a modal (a shared link, a refresh after the entries were
 * dropped, a bookmark) is different: the browser has only that one entry, and Back
 * from it would leave the app while a modal is on screen.
 *
 * `structureModalHistory` repairs that before the router starts. It rewrites the
 * landing entry to the page without its modals, then pushes one entry per modal on
 * top, so the stack looks exactly as if the listener had opened them by hand:
 *
 *     [ /library ]  [ /library?modal=player ]  [ /library?modal=player&modal=queue ]
 *
 * Back then closes the queue, then the player, and only the next Back leaves.
 *
 * Entries the app creates carry `usr[FLAG] = <number of modals in that entry>`. The
 * flag survives a refresh (the browser keeps `history.state`), which is how a
 * refreshed modal is recognised as already structured and left alone.
 */
import { parseModals, tidySearch, withModals } from './codec';

export const FLAG = 'auralisModals';

/** The part of `window.history` this needs, so tests can supply their own. */
export interface HistoryLike {
  state: unknown;
  replaceState(data: unknown, unused: string, url?: string | null): void;
  pushState(data: unknown, unused: string, url?: string | null): void;
}

interface RouterState {
  usr?: Record<string, unknown> | null;
  key?: string;
  idx?: number;
}

const asRouterState = (state: unknown): RouterState => (state && typeof state === 'object' ? (state as RouterState) : {});

/** How many modals the current history entry holds, according to the flag the app put there. */
export function modalDepthOf(state: unknown): number {
  const value = asRouterState(state).usr?.[FLAG];
  return typeof value === 'number' && value > 0 ? value : 0;
}

export type Structured = 'none' | 'tidied' | 'synthesized';

function randomKey(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * Make the landing entry safe. Call once, before `createBrowserRouter`.
 *
 * - no modal in the URL: nothing to do (junk values are tidied out of the address);
 * - modals present and already flagged: it is our own entry, leave it;
 * - modals present and not flagged: build the stack described above.
 */
export function structureModalHistory(
  history: HistoryLike,
  location: { pathname: string; search: string; hash: string },
  makeKey: () => string = randomKey,
): Structured {
  const entries = parseModals(location.search);
  const tidy = tidySearch(location.search);
  const current = asRouterState(history.state);
  const flagged = modalDepthOf(history.state) > 0;
  const at = (search: string) => `${location.pathname}${search}${location.hash}`;

  if (entries.length === 0 || flagged) {
    if (tidy === null) return 'none';
    history.replaceState(history.state, '', at(tidy));
    return 'tidied';
  }

  const index = typeof current.idx === 'number' ? current.idx : 0;
  // The landing entry becomes the page itself…
  history.replaceState({ usr: current.usr ?? null, key: current.key ?? makeKey(), idx: index }, '', at(withModals(location.search, [])));
  // …and each modal is pushed back on top of it, in order.
  entries.forEach((_, i) => {
    history.pushState(
      { usr: { [FLAG]: i + 1 }, key: makeKey(), idx: index + i + 1 },
      '',
      at(withModals(location.search, entries.slice(0, i + 1))),
    );
  });
  return 'synthesized';
}
