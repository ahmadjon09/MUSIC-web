/** Right rail queue: reorder by drag or keyboard, remove, jump to a track. */

import { useMemo, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { PanelClose, SidePanel } from '../components/SidePanel';

interface Props {
  onClose: () => void;
  originLabel: string;
  originHref?: string;
}

export function QueuePanel({ onClose, originLabel, originHref }: Props) {
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const removeFromQueue = usePlayer((state) => state.removeFromQueue);
  const moveInQueue = usePlayer((state) => state.moveInQueue);
  const clearQueue = usePlayer((state) => state.clearQueue);
  const playQueue = usePlayer((state) => state.playQueue);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);

  const upcoming = useMemo(() => queue.slice(index + 1), [queue, index]);
  const current = queue[index] ?? null;
  const totalMs = useMemo(() => queue.reduce((sum, track) => sum + track.duration_ms, 0), [queue]);

  function handleKey(event: React.KeyboardEvent, position: number) {
    const absolute = index + 1 + position;
    if (event.key === 'ArrowUp' && absolute > index + 1) {
      event.preventDefault();
      moveInQueue(absolute, absolute - 1);
      window.setTimeout(() => {
        const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-queue-row]');
        buttons?.[position - 1]?.focus();
      }, 0);
    }
    if (event.key === 'ArrowDown' && absolute < queue.length - 1) {
      event.preventDefault();
      moveInQueue(absolute, absolute + 1);
      window.setTimeout(() => {
        const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-queue-row]');
        buttons?.[position + 1]?.focus();
      }, 0);
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      removeFromQueue(absolute);
    }
  }

  const header = (
    <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold leading-tight">Queue</h2>
        <p className="mt-0.5 truncate text-[11.5px] text-ink-2">
          {queue.length} {queue.length === 1 ? 'track' : 'tracks'} · {formatDuration(totalMs)}
          {originLabel && (
            <>
              {' · '}
              {originHref ? (
                <a href={originHref} className="hover:text-ink-0">
                  from {originLabel}
                </a>
              ) : (
                <>from {originLabel}</>
              )}
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={clearQueue}
          disabled={queue.length === 0}
          className="rounded-full px-2 py-1.5 text-[11.5px] text-ink-2 transition hover:bg-surface-2 hover:text-danger disabled:opacity-40"
        >
          Clear
        </button>
        <PanelClose onClick={onClose} label="Close queue" />
      </div>
    </header>
  );

  return (
    <SidePanel label="Play queue" onClose={onClose} header={header}>
      <div className="px-2 py-2">
        {current && (
          <section aria-labelledby="queue-now">
            <h3 id="queue-now" className="px-2 pb-1.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-2">
              Now playing
            </h3>
            <QueueRow track={current} active />
          </section>
        )}

        {upcoming.length > 0 ? (
          <section aria-labelledby="queue-next" className="mt-4">
            <div className="flex items-baseline justify-between px-2 pb-1.5">
              <h3 id="queue-next" className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-2">
                Next up
              </h3>
              <span className="text-[10.5px] text-ink-2">Drag to reorder</span>
            </div>
            <ol ref={listRef} className="space-y-0.5">
              {upcoming.map((track, position) => (
                <li key={`${track.id}-${position}`}>
                  <QueueRow
                    track={track}
                    position={position}
                    dragging={dragIndex === index + 1 + position}
                    dragOver={overIndex === index + 1 + position}
                    onDragStart={() => setDragIndex(index + 1 + position)}
                    onDragOver={() => setOverIndex(index + 1 + position)}
                    onDrop={() => {
                      if (dragIndex !== null && overIndex !== null) moveInQueue(dragIndex, overIndex);
                      setDragIndex(null);
                      setOverIndex(null);
                    }}
                    onDragEnd={() => {
                      setDragIndex(null);
                      setOverIndex(null);
                    }}
                    onKeyDown={(event) => handleKey(event, position)}
                    onRemove={() => removeFromQueue(index + 1 + position)}
                    onPlay={() => playQueue(queue, index + 1 + position, { label: originLabel, href: originHref })}
                  />
                </li>
              ))}
            </ol>
          </section>
        ) : (
          <div className="mx-2 mt-4 rounded-[12px] border border-dashed border-line px-4 py-8 text-center">
            <Icon name="queue" size={18} className="mx-auto mb-2 text-ink-2" />
            <p className="text-[13px] text-ink-1">The queue is empty</p>
            <p className="mt-1 text-[12px] text-ink-2">Add tracks with “Play next” from any card.</p>
          </div>
        )}
      </div>
    </SidePanel>
  );
}

function QueueRow({
  track,
  active = false,
  position,
  dragging,
  dragOver,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onKeyDown,
  onRemove,
  onPlay,
}: {
  track: { id: string; title: string; duration_ms: number; artist: { username: string }; artwork: { small: string | null } };
  active?: boolean;
  position?: number;
  dragging?: boolean;
  dragOver?: boolean;
  onDragStart?: () => void;
  onDragOver?: () => void;
  onDrop?: () => void;
  onDragEnd?: () => void;
  onKeyDown?: (event: React.KeyboardEvent) => void;
  onRemove?: () => void;
  onPlay?: () => void;
}) {
  return (
    <div
      draggable={Boolean(onDragStart)}
      onDragStart={onDragStart}
      onDragOver={(event) => {
        if (onDragOver) {
          event.preventDefault();
          onDragOver();
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDrop?.();
      }}
      onDragEnd={onDragEnd}
      className={`group flex items-center gap-2.5 rounded-[9px] px-2 py-1.5 transition-colors ${
        dragOver ? 'bg-accent-soft' : active ? 'bg-surface-2' : 'hover:bg-surface-2'
      } ${dragging ? 'opacity-40' : ''}`}
    >
      {onDragStart ? (
        <span className="hidden w-3 shrink-0 cursor-grab justify-center text-ink-2 opacity-0 transition group-hover:opacity-100 sm:flex" aria-hidden="true">
          <Icon name="grip" size={14} />
        </span>
      ) : null}

      <button
        type="button"
        data-queue-row
        onKeyDown={onKeyDown}
        onClick={onPlay}
        className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-2 transition hover:text-ink-0"
        aria-label={active ? `${track.title}, playing` : `Play ${track.title}`}
        aria-current={active ? 'true' : undefined}
        disabled={active}
      >
        {active ? (
          <span className="eq" data-paused="false" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        ) : (
          <>
            <span className="text-[11px] nums group-hover:hidden">{position !== undefined ? position + 1 : ''}</span>
            <span className="hidden group-hover:block">
              <Icon name="play" size={12} />
            </span>
          </>
        )}
      </button>

      <img
        src={track.artwork.small || '/default-artwork.svg'}
        alt=""
        width={34}
        height={34}
        loading="lazy"
        className="h-[34px] w-[34px] shrink-0 rounded-[6px] object-cover"
        onError={(e) => {
          e.currentTarget.onerror = null;
          e.currentTarget.src = '/default-artwork.svg';
        }}
      />

      <div className="min-w-0 flex-1">
        <p className={`line-clamp-1 text-[12.5px] ${active ? 'text-accent' : 'text-ink-0'}`}>{track.title}</p>
        <p className="line-clamp-1 text-[11px] text-ink-2">{track.artist.username}</p>
      </div>
      <span className="shrink-0 text-[11px] text-ink-2 nums">{formatDuration(track.duration_ms)}</span>

      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${track.title} from queue`}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-ink-2 opacity-0 transition hover:bg-surface-3 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 touch-visible"
        >
          <Icon name="close" size={13} />
        </button>
      )}
    </div>
  );
}
