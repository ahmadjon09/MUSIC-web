import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
 * Uses `ResizeObserver` instead of per-render `getBoundingClientRect()` so scrolling
 * never triggers synchronous layout forced-reflows across hundreds of tracks.
 */
export function VirtualList<T>({ items, rowHeight, getKey, render, onEnd, overscan = 10, label }: VirtualListProps<T>) {
  const scroller = useScroller();
  const box = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);

  useLayoutEffect(() => {
    const el = box.current;
    if (!scroller || !el) return;
    const measure = () => {
      if (!box.current) return;
      const next = Math.round(
        box.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
      );
      setMargin((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (el.parentElement) observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [scroller, items.length]);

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
  useEffect(() => {
    if (lastIndex >= 0 && lastIndex >= items.length - 6) endRef.current?.();
  }, [lastIndex, items.length]);

  return (
    <div ref={box} role="list" aria-label={label} style={{ height: virtual.getTotalSize(), position: 'relative' }}>
      {rows.map((row) => (
        <div
          key={row.key}
          role="listitem"
          data-index={row.index}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: rowHeight,
            transform: `translate3d(0, ${row.start - margin}px, 0)`,
            willChange: 'transform',
          }}
        >
          {render(items[row.index] as T, row.index)}
        </div>
      ))}
    </div>
  );
}
