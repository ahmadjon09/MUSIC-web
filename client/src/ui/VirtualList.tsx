import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useScroller } from './scroller';

interface VirtualListProps<T> {
  items: readonly T[];
  /** Every row is exactly this tall (px). Fixed heights are what make this cheap and shift-free. */
  rowHeight: number;
  getKey: (item: T, index: number) => string;
  render: (item: T, index: number) => ReactNode;
  /** Called when the last rows come into view: load the next page. */
  onEnd?: () => void;
  overscan?: number;
  label?: string;
}

/**
 * A long list that only puts what is on screen in the DOM.
 *
 * A listener can scroll through hundreds of tracks (an endless "more like this"
 * list, a queue, a library); rendering all of them would cost memory and every frame.
 * This renders the visible rows plus a few either side, positioned with transforms, and
 * scrolls against the app's own scroll container rather than a box of its own, so it
 * sits in the page like any other block.
 */
export function VirtualList<T>({ items, rowHeight, getKey, render, onEnd, overscan = 8, label }: VirtualListProps<T>) {
  const scroller = useScroller();
  const box = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);

  // Where this list starts inside the scroller. Re-measured every render: it is cheap,
  // and content above (a header that wrapped, a banner that appeared) can move it.
  useLayoutEffect(() => {
    if (!scroller || !box.current) return;
    const next = Math.round(box.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
    if (next !== margin) setMargin(next);
  });

  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller,
    estimateSize: () => rowHeight,
    overscan,
    scrollMargin: margin,
    getItemKey: (index) => getKey(items[index] as T, index),
  });

  const rows = virtual.getVirtualItems();
  const lastIndex = rows.length > 0 ? rows[rows.length - 1]!.index : -1;
  const endRef = useRef(onEnd);
  endRef.current = onEnd;
  useLayoutEffect(() => {
    if (lastIndex >= 0 && lastIndex >= items.length - 6) endRef.current?.();
  }, [lastIndex, items.length]);

  return (
    <div ref={box} role="list" aria-label={label} style={{ height: virtual.getTotalSize(), position: 'relative' }}>
      {rows.map((row) => (
        <div
          key={row.key}
          role="listitem"
          data-index={row.index}
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: rowHeight, transform: `translate3d(0, ${row.start - margin}px, 0)` }}
        >
          {render(items[row.index] as T, row.index)}
        </div>
      ))}
    </div>
  );
}
