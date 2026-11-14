import { Suspense, useEffect, useRef, useState } from 'react';
import { type ModalEntry } from './codec';
import { ModalRoute } from './ModalRoute';
import { REGISTRY } from './registry';
import { useModals } from './useModals';
import { Spinner } from '../ui/Spinner';

/** Long enough for the exit animation (0.22–0.24s) to finish. */
const LEAVE_MS = 260;

interface Item {
  key: string;
  entry: ModalEntry;
  depth: number;
  closing: boolean;
}

/**
 * The stack from the URL, plus whatever just left, kept mounted long enough to animate
 * out. A modal removed by the Back button disappears from the URL at once; without this
 * it would vanish instead of sliding away.
 */
export function useLeaving(stack: readonly ModalEntry[]): Item[] {
  const [items, setItems] = useState<Item[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    setItems((previous) => {
      const live: Item[] = stack.map((entry, depth) => ({ key: `${depth}:${entry.token}`, entry, depth, closing: false }));
      const keys = new Set(live.map((item) => item.key));
      const leaving = previous.filter((item) => !keys.has(item.key)).map((item) => ({ ...item, closing: true }));
      if (leaving.some((item) => !previous.find((p) => p.key === item.key && p.closing))) {
        const timer = setTimeout(() => {
          timers.current.delete(timer);
          setItems((current) => current.filter((item) => !item.closing));
        }, LEAVE_MS);
        timers.current.add(timer);
      }
      return [...live, ...leaving].sort((a, b) => a.depth - b.depth);
    });
  }, [stack]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  return items;
}

/** Renders every open modal, each in the shared ModalRoute shell. */
export function ModalHost() {
  const { stack, close } = useModals();
  const items = useLeaving(stack);
  const topDepth = Math.max(-1, ...items.filter((item) => !item.closing).map((item) => item.depth));

  // The page behind a modal is inert: focus, taps and screen readers stay in front.
  useEffect(() => {
    const app = document.getElementById('app');
    if (!app) return;
    if (items.length > 0) app.setAttribute('inert', '');
    else app.removeAttribute('inert');
    return () => app.removeAttribute('inert');
  }, [items.length]);

  return (
    <>
      {items.map((item) => {
        const def = REGISTRY[item.entry.kind];
        const Content = def.Content;
        return (
          <ModalRoute
            key={item.key}
            label={def.label}
            presentation={def.presentation}
            size={def.size}
            dismissible={def.dismissible}
            depth={item.depth}
            isTop={!item.closing && item.depth === topDepth}
            covered={!item.closing && item.depth < topDepth}
            closing={item.closing}
            onClose={close}
          >
            <Suspense fallback={<div className="grid flex-1 place-items-center p-10"><Spinner /></div>}>
              <Content args={item.entry.args} />
            </Suspense>
          </ModalRoute>
        );
      })}
    </>
  );
}
