import { LoaderCircle, ArrowDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../lib/cn';
import { useScroller } from './scroller';

const THRESHOLD = 72;
const MAX_PULL = 110;

/**
 * Pull down at the top of a screen to refresh it, as on a phone.
 *
 * It listens on the app's scroll container, only starts when that is scrolled to the
 * very top, and moves one indicator with a transform. The browser's own overscroll is
 * already switched off for the app (overscroll-behavior), so the two never fight.
 * Where there is no touch (a desktop), it is not there at all.
 */
export function PullToRefresh({ onRefresh }: { onRefresh: () => Promise<unknown> | void }) {
  const scroller = useScroller();
  const indicator = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'idle' | 'ready' | 'busy'>('idle');
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  useEffect(() => {
    if (!scroller || !('ontouchstart' in window)) return;
    let startY = 0;
    let pull = 0;
    let active = false;
    let busy = false;

    const show = (distance: number, animate: boolean) => {
      const el = indicator.current;
      if (!el) return;
      el.style.transition = animate ? 'transform 0.25s var(--ease-out), opacity 0.2s' : 'none';
      el.style.transform = `translate3d(-50%, ${distance - 48}px, 0)`;
      el.style.opacity = String(Math.min(1, distance / 40));
    };
    const onStart = (event: TouchEvent) => {
      if (busy || scroller.scrollTop > 0 || event.touches.length !== 1) return;
      startY = event.touches[0]!.clientY;
      active = true;
      pull = 0;
    };
    const onMove = (event: TouchEvent) => {
      if (!active) return;
      const dy = event.touches[0]!.clientY - startY;
      if (dy <= 0 || scroller.scrollTop > 0) {
        if (pull > 0) show(0, true);
        active = dy > 0 && scroller.scrollTop === 0;
        pull = 0;
        return;
      }
      // Resistance: the further it is pulled, the less it follows the finger.
      pull = Math.min(MAX_PULL, dy * 0.5);
      if (event.cancelable) event.preventDefault();
      show(pull, false);
      setState(pull >= THRESHOLD ? 'ready' : 'idle');
    };
    const onEnd = async () => {
      if (!active) return;
      active = false;
      if (pull >= THRESHOLD && !busy) {
        busy = true;
        setState('busy');
        show(56, true);
        try {
          await refresh.current();
        } catch {
          /* a failed refresh keeps what is on screen */
        }
        busy = false;
      }
      setState('idle');
      show(0, true);
      pull = 0;
    };

    scroller.addEventListener('touchstart', onStart, { passive: true });
    scroller.addEventListener('touchmove', onMove, { passive: false });
    scroller.addEventListener('touchend', onEnd, { passive: true });
    scroller.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      scroller.removeEventListener('touchstart', onStart);
      scroller.removeEventListener('touchmove', onMove);
      scroller.removeEventListener('touchend', onEnd);
      scroller.removeEventListener('touchcancel', onEnd);
    };
  }, [scroller]);

  return (
    <div
      ref={indicator}
      aria-hidden
      className="pointer-events-none absolute left-1/2 top-[var(--sat)] z-[25] grid size-10 place-items-center rounded-full bg-surface-3 text-ink-1 shadow-2"
      style={{ transform: 'translate3d(-50%, -48px, 0)', opacity: 0 }}
    >
      {state === 'busy' ? <LoaderCircle size={20} className="animate-spin" /> : <ArrowDown size={20} className={cn('transition-transform duration-150', state === 'ready' && 'rotate-180')} />}
    </div>
  );
}
