import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

/* ---------------------------------------------------------------- media queries */

export function useMediaQuery(query: string): boolean {
  const subscribe = (notify: () => void) => {
    if (typeof matchMedia === 'undefined') return () => undefined;
    const list = matchMedia(query);
    list.addEventListener('change', notify);
    return () => list.removeEventListener('change', notify);
  };
  const snapshot = () => (typeof matchMedia === 'undefined' ? false : matchMedia(query).matches);
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

/** Tablets and up: the rail or sidebar replaces the tab bar, sheets become dialogs. */
export const useIsWide = (): boolean => useMediaQuery('(min-width: 768px)');
export const useReducedMotion = (): boolean => useMediaQuery('(prefers-reduced-motion: reduce)');

/** `value`, but only after it has stopped changing for `ms`: for search-as-you-type. */
export function useDebounced<T>(value: T, ms = 220): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/* ---------------------------------------------------------------- connectivity */

export function useOnline(): boolean {
  const subscribe = (notify: () => void) => {
    window.addEventListener('online', notify);
    window.addEventListener('offline', notify);
    return () => {
      window.removeEventListener('online', notify);
      window.removeEventListener('offline', notify);
    };
  };
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
}

/* ---------------------------------------------------------------- scroll lock */

let locks = 0;

/**
 * Freeze the page behind a modal. Reference-counted, because stacked modals each lock
 * and only the last one out may unlock. The app scrolls inside <main>, so the lock is
 * a class on <html> that the stylesheet turns into `overflow: hidden` on it.
 */
export function lockScroll(): () => void {
  locks += 1;
  document.documentElement.classList.add('scroll-locked');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks <= 0) {
      locks = 0;
      document.documentElement.classList.remove('scroll-locked');
    }
  };
}

/* ---------------------------------------------------------------- on-screen keyboard */

/**
 * Pixels the on-screen keyboard covers at the bottom of the layout viewport. Where the
 * browser resizes the layout for the keyboard (Android with interactive-widget=
 * resizes-content) this stays 0; on iOS only the visual viewport shrinks, and this is
 * what lets a sheet lift its input above the keyboard.
 */
export function useKeyboardInset(enabled = true): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !viewport) return;
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [enabled]);
  return inset;
}

/* ---------------------------------------------------------------- focus */

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => !el.hasAttribute('inert') && el.offsetParent !== null);
}

/**
 * Keep Tab inside `ref` while `active`, move focus in when it activates, and give it
 * back to whatever had it (the button that opened the modal) when it deactivates.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const root = ref.current;
    if (!root || !active) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const frame = requestAnimationFrame(() => {
      const target = root.querySelector<HTMLElement>('[data-autofocus]') ?? tabbables(root)[0] ?? root;
      target.focus({ preventScroll: true });
    });

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = tabbables(root);
      if (items.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === root)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      } else if (!root.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
      // One tick later: the page behind a modal is inert until the commit that closes it
      // has finished, and an inert element cannot take focus.
      setTimeout(() => {
        if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({ preventScroll: true });
      }, 0);
    };
  }, [ref, active]);
}

/* ---------------------------------------------------------------- gestures */

interface DragOptions {
  enabled: boolean;
  onDismiss: () => void;
}

/**
 * Swipe a panel down to dismiss it. Only a touch that starts on `[data-drag-handle]`
 * drags (the content keeps its own scrolling), movement is a transform on the panel and
 * a CSS variable on the root for the scrim, so nothing but the compositor works.
 * A flick or a drag past a quarter of the panel dismisses; anything less springs back.
 */
export function useDragDismiss(panel: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>, options: DragOptions): void {
  const dismiss = useRef(options.onDismiss);
  dismiss.current = options.onDismiss;

  useEffect(() => {
    const el = panel.current;
    if (!el || !options.enabled) return;
    let id = -1;
    let startY = 0;
    let startX = 0;
    let startAt = 0;
    let dy = 0;
    let dragging = false;

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || !event.isPrimary) return;
      const target = event.target as Element | null;
      if (!target?.closest('[data-drag-handle]')) return;
      // A tap on a control inside the handle (the player's collapse / more buttons,
      // the cover button) must reach the control. Tracking it as a drag would let
      // pointer capture steal the click whenever a finger trembles a few pixels.
      if (target.closest('button, a, input, textarea, select, [role="slider"], [role="switch"], [role="menuitem"], [contenteditable="true"]')) return;
      id = event.pointerId;
      startY = event.clientY;
      startX = event.clientX;
      startAt = event.timeStamp;
      dy = 0;
      dragging = false;
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== id) return;
      dy = event.clientY - startY;
      if (!dragging) {
        // Only a mostly-vertical pull is a dismiss: horizontal jitter on a tap
        // must not turn into a drag (and must not steal the tap's click).
        const dx = event.clientX - startX;
        if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx)) return;
        dragging = true;
        el.setPointerCapture(id);
        el.style.transition = 'none';
      }
      const y = Math.max(0, dy);
      el.style.transform = `translate3d(0, ${y}px, 0)`;
      root.current?.style.setProperty('--drag', String(Math.min(1, y / Math.max(1, el.offsetHeight))));
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== id) return;
      const moved = dragging;
      id = -1;
      dragging = false;
      if (!moved) return;
      const velocity = dy / Math.max(1, event.timeStamp - startAt);
      if (dy > el.offsetHeight * 0.25 || velocity > 0.6) {
        root.current?.setAttribute('data-dragged', '');
        el.style.transition = 'transform 0.18s ease-in';
        el.style.transform = 'translate3d(0, 100%, 0)';
        root.current?.style.setProperty('--drag', '1');
        dismiss.current();
      } else {
        el.style.transition = 'transform 0.24s var(--ease-out)';
        el.style.transform = '';
        root.current?.style.setProperty('--drag', '0');
      }
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
    };
  }, [panel, root, options.enabled]);
}
