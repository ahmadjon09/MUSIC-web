import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { stripModals } from '../modals/codec';
import { useScroller } from '../ui/scroller';

const STORAGE_KEY = 'auralis.scroll.v1';
const MAX_ENTRIES = 60;
/** How long to keep trying to restore a position while the page's content is still arriving. */
const RESTORE_WINDOW_MS = 1200;

const positions = new Map<string, number>(
  (() => {
    try {
      return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]') as [string, number][];
    } catch {
      return [];
    }
  })(),
);

function remember(key: string, top: number): void {
  positions.delete(key);
  positions.set(key, top);
  while (positions.size > MAX_ENTRIES) positions.delete(positions.keys().next().value as string);
}

function save(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...positions]));
  } catch {
    /* storage unavailable: positions simply do not survive a refresh */
  }
}

/** The address of a page, without the modals laid over it: a modal is not a place the scroll belongs to. */
export const pageKey = (pathname: string, search: string): string => pathname + stripModals(search);

/**
 * Put the page back where the listener left it.
 *
 * Going Back (or Forward) restores the scroll position of the page you return to;
 * arriving by tapping a link starts at the top. Opening or closing a modal does neither,
 * because the page key ignores modals. Positions are recorded as the page scrolls and
 * never when it is left: by then its content is already gone and the browser has clamped
 * the position, so a departure-time reading is always wrong. They are kept for the
 * session, so a refresh also returns to the same place.
 */
export function ScrollManager() {
  const scroller = useScroller();
  const location = useLocation();
  const navigationType = useNavigationType();
  const key = pageKey(location.pathname, location.search);
  const current = useRef(key);

  // Record continuously, under the key of the page that is on screen.
  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        remember(current.current, scroller.scrollTop);
      });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const onHide = () => {
      remember(current.current, scroller.scrollTop);
      save();
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onHide);
      cancelAnimationFrame(frame);
    };
  }, [scroller]);

  const first = useRef(true);
  useLayoutEffect(() => {
    if (!scroller) return;
    const changedPage = current.current !== key;
    const arriving = first.current || changedPage;
    // Do NOT record the page being left here. By now React has already swapped in the new
    // page and the browser has clamped scrollTop to whatever fits it (usually 0), which
    // would overwrite the real position the scroll listener has been keeping all along.
    current.current = key;
    if (!arriving) return; // a modal opened or closed: the page stays exactly where it is
    const wasFirst = first.current;
    first.current = false;

    const target = navigationType === 'POP' || wasFirst ? (positions.get(key) ?? 0) : 0;
    if (target === 0) {
      scroller.scrollTop = 0;
      return;
    }
    // The page may not be tall enough yet (its data is still loading): keep trying briefly.
    const until = performance.now() + RESTORE_WINDOW_MS;
    let frame = 0;
    const attempt = () => {
      scroller.scrollTop = target;
      if (Math.abs(scroller.scrollTop - target) > 2 && performance.now() < until) frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [scroller, key, navigationType]);

  return null;
}
