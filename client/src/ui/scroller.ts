import { createContext, useContext } from 'react';

/**
 * The element the app scrolls inside (<main>). The document itself never scrolls,
 * so anything that needs scroll position (virtual lists, pull-to-refresh, scroll
 * restoration, collapsing headers) asks for this instead of reaching for `window`.
 */
export const ScrollerContext = createContext<HTMLElement | null>(null);
export const useScroller = (): HTMLElement | null => useContext(ScrollerContext);
