/**
 * A horizontal, snapping row of track cards.
 *
 * A row is the right shape on a phone: one thumb flick moves through the row
 * without swallowing the whole page, and the next section stays a short scroll
 * away. On a wide screen the same markup becomes a grid-friendly scroller with
 * arrow buttons, so nothing is reachable only by trackpad.
 *
 * Scrolling is native (`overflow-x-auto` + `snap`, `scroll-smooth` is avoided on
 * purpose: momentum already feels right, and an animated jump fights the finger).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../islands/Icon';
import { TrackTile } from './TrackTile';
import type { Track } from '../lib/types';

interface Props {
  title: string;
  /** Why this row exists, in the listener's terms. Omitted when there is nothing to say. */
  hint?: string;
  href?: string;
  hrefLabel?: string;
  tracks: Track[];
  label: string;
  loading?: boolean;
}

export function TrackRow({ title, hint, href, hrefLabel = 'See all', tracks, label, loading = false }: Props) {
  const scroller = useRef<HTMLUListElement | null>(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const node = scroller.current;
    if (!node) return;
    const max = node.scrollWidth - node.clientWidth;
    setEdges({ start: node.scrollLeft <= 4, end: max <= 4 || node.scrollLeft >= max - 4 });
  }, []);

  useEffect(() => {
    measure();
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure, tracks.length]);

  const nudge = (direction: 1 | -1) => {
    const node = scroller.current;
    if (!node) return;
    node.scrollBy({ left: direction * Math.max(240, node.clientWidth * 0.8), behavior: 'smooth' });
  };

  if (!loading && tracks.length === 0) return null;

  return (
    <section className="mb-10" aria-labelledby={`row-${label.replace(/\W+/g, '-').toLowerCase()}`}>
      <div className="mb-3 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2
            id={`row-${label.replace(/\W+/g, '-').toLowerCase()}`}
            className="truncate text-[19px] font-semibold tracking-[-0.01em]"
          >
            {title}
          </h2>
          {hint && <p className="mt-0.5 truncate text-[11.5px] text-ink-2">{hint}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => nudge(-1)}
            disabled={edges.start}
            aria-label="Scroll left"
            className="icon-btn hidden h-8 w-8 disabled:opacity-30 lg:grid"
          >
            <Icon name="chevron-left" size={16} />
          </button>
          <button
            type="button"
            onClick={() => nudge(1)}
            disabled={edges.end}
            aria-label="Scroll right"
            className="icon-btn hidden h-8 w-8 disabled:opacity-30 lg:grid"
          >
            <Icon name="chevron-right" size={16} />
          </button>
          {href && (
            <a href={href} className="ml-1 shrink-0 text-[12px] text-ink-2 transition-colors hover:text-ink-0">
              {hrefLabel}
            </a>
          )}
        </div>
      </div>

      <ul
        ref={scroller}
        onScroll={measure}
        className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 [scrollbar-width:none] lg:gap-4"
      >
        {loading
          ? Array.from({ length: 5 }, (_, index) => (
              <li key={index} className="w-[148px] shrink-0 animate-pulse sm:w-[168px]" aria-hidden="true">
                <div className="mb-2.5 aspect-square rounded-[12px] bg-surface-2" />
                <div className="h-3 w-3/4 rounded bg-surface-2" />
              </li>
            ))
          : tracks.map((track, index) => (
              <li key={track.id} className="w-[148px] shrink-0 snap-start sm:w-[168px] lg:w-[184px]">
                <TrackTile track={track} row={tracks} index={index} label={label} href={href ?? '/'} />
              </li>
            ))}
      </ul>
    </section>
  );
}
