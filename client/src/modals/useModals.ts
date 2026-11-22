import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { makeToken, parseModals, parseToken, pushModal, withModals, type ModalEntry, type ModalKind } from './codec';
import { rememberOpener } from './focus';
import { FLAG, modalDepthOf } from './history';

/** How long to wait for the browser to finish walking back before pushing the next page. */
const POP_TIMEOUT_MS = 500;

/** Walk back `steps` entries, then run `then` once the browser has settled there. */
function popThen(steps: number, then: () => void): void {
  let done = false;
  let timer: ReturnType<typeof setTimeout>;
  const run = () => {
    if (done) return;
    done = true;
    window.removeEventListener('popstate', run);
    clearTimeout(timer);
    then();
  };
  window.addEventListener('popstate', run);
  timer = setTimeout(run, POP_TIMEOUT_MS); // popstate does not fire if there was nowhere to go
  window.history.go(-steps);
}

export interface Modals {
  /** The modals on screen, bottom first. */
  stack: ModalEntry[];
  top: ModalEntry | undefined;
  /** Open a modal: pushes a history entry, so Back closes it. */
  open: (kind: ModalKind, ...args: (string | undefined)[]) => void;
  /** Swap the topmost modal for another without growing history (sign in ⇄ create account). */
  replaceTop: (kind: ModalKind, ...args: (string | undefined)[]) => void;
  /** Close the topmost modal. Safe to call twice: the second call is ignored. */
  close: () => void;
  /** Close modals until `depth` remain (0 closes them all). */
  closeTo: (depth: number) => void;
  closeAll: () => void;
  /**
   * Leave the current page's modals and go somewhere else, as if the listener had
   * closed them first. Back from the destination then returns to the page they were
   * on, not to a modal that is no longer relevant.
   */
  goTo: (to: string) => void;
}

/**
 * The one way the app opens and closes anything that overlays a page.
 *
 * Opening pushes a history entry; closing walks back over it (or, for a modal that
 * somehow has no entry beneath it, replaces the entry with the page). Either way the
 * history stays clean and the Back button never lands on a stale overlay.
 */
export function useModals(): Modals {
  const location = useLocation();
  const navigate = useNavigate();
  const stack = useMemo(() => parseModals(location.search), [location.search]);

  // The depth a close is already underway for. A second tap on X, or X then Escape,
  // before the browser has moved must not pop a second entry and leave the page.
  const pending = useRef<number | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [location.key]);

  const at = useCallback(
    (search: string) => ({ pathname: location.pathname, search, hash: location.hash }),
    [location.pathname, location.hash],
  );

  const open = useCallback<Modals['open']>(
    (kind, ...args) => {
      const token = makeToken(kind, ...args);
      if (!parseToken(token)) return; // never push something the app would then ignore
      if (stack[stack.length - 1]?.token === token) return;
      rememberOpener(token);
      const search = pushModal(location.search, token);
      const nextDepth = parseModals(search).length;
      navigate(at(search), { replace: nextDepth <= stack.length, state: { [FLAG]: nextDepth }, preventScrollReset: true });
    },
    [at, location.search, navigate, stack],
  );

  const replaceTop = useCallback<Modals['replaceTop']>(
    (kind, ...args) => {
      const entry = parseToken(makeToken(kind, ...args));
      if (!entry || stack.length === 0) return;
      navigate(at(withModals(location.search, [...stack.slice(0, -1), entry])), {
        replace: true,
        state: { [FLAG]: stack.length },
        preventScrollReset: true,
      });
    },
    [at, location.search, navigate, stack],
  );

  const closeTo = useCallback(
    (depth: number) => {
      const steps = stack.length - Math.max(0, depth);
      if (steps <= 0 || pending.current === stack.length) return;
      pending.current = stack.length;
      if (modalDepthOf(window.history.state) > 0) {
        const desired = withModals(location.search, stack.slice(0, Math.max(0, depth)));
        popThen(steps, () => {
          if (window.location.pathname === location.pathname && window.location.search !== desired) {
            navigate(at(desired), { replace: true, state: { [FLAG]: Math.max(0, depth) }, preventScrollReset: true });
          }
        });
      } else {
        // No entry beneath this one (should not happen once history is structured): replace instead.
        navigate(at(withModals(location.search, stack.slice(0, Math.max(0, depth)))), { replace: true, preventScrollReset: true });
      }
    },
    [at, location.pathname, location.search, navigate, stack],
  );

  const close = useCallback(() => closeTo(stack.length - 1), [closeTo, stack.length]);
  const closeAll = useCallback(() => closeTo(0), [closeTo]);

  const goTo = useCallback(
    (to: string) => {
      if (stack.length === 0) {
        navigate(to);
        return;
      }
      if (pending.current === stack.length) return;
      pending.current = stack.length;
      const depth = modalDepthOf(window.history.state);
      if (depth > 0) popThen(depth, () => navigate(to));
      else navigate(to, { replace: true });
    },
    [navigate, stack.length],
  );

  return { stack, top: stack[stack.length - 1], open, replaceTop, close, closeTo, closeAll, goTo };
}
