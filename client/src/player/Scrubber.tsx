import { t } from '../lib/i18n';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '../lib/cn';
import { formatDuration } from '../lib/format';

interface ScrubberProps {
  /** Current position, seconds. */
  value: number;
  /** Duration, seconds (0 while unknown). */
  max: number;
  /** 0..1 of the track already downloaded. */
  buffered?: number;
  onSeek: (seconds: number) => void;
  /** Spoken name, e.g. "Seek in Golden Hour". */
  label: string;
  /** Show elapsed and remaining time beneath. */
  times?: boolean;
  className?: string;
}

const KEY_STEP = 5;
const PAGE_STEP = 30;

/**
 * A seek bar that works with a thumb, a mouse and a keyboard.
 *
 * The visible bar is 4px, but the control is 44px tall, so it is easy to grab; while
 * dragging, the position follows the finger and is only applied on release, which keeps
 * a scrub from stuttering the audio. It is a real `slider` for assistive tech, with a
 * spoken value ("1:23 of 3:45"), arrow keys for ±5s and Page Up/Down for ±30s.
 */
export function Scrubber({ value, max, buffered = 0, onSeek, label, times = true, className }: ScrubberProps) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const known = max > 0 && Number.isFinite(max);
  const shown = drag ?? value;
  const ratio = known ? Math.min(1, Math.max(0, shown / max)) : 0;

  const at = (event: PointerEvent): number => {
    const rect = track.current!.getBoundingClientRect();
    return known ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * max : 0;
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (!known) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag(at(event));
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (drag !== null) setDrag(at(event));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    onSeek(at(event));
    setDrag(null);
  };
  const key = (event: KeyboardEvent) => {
    if (!known) return;
    const steps: Record<string, number> = { ArrowRight: KEY_STEP, ArrowUp: KEY_STEP, ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP, PageUp: PAGE_STEP, PageDown: -PAGE_STEP };
    if (event.key === 'Home') onSeek(0);
    else if (event.key === 'End') onSeek(Math.max(0, max - 1));
    else if (event.key in steps) onSeek(Math.min(max, Math.max(0, value + steps[event.key]!)));
    else return;
    event.preventDefault();
  };

  return (
    <div className={className}>
      <div
        role="slider"
        tabIndex={known ? 0 : -1}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(max)}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={known ? t("{current} of {duration}", { current: formatDuration(shown * 1000), duration: formatDuration(max * 1000) }) : t("Loading")}
        aria-disabled={!known}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={key}
        className="group relative flex h-11 touch-none items-center"
      >
        <div ref={track} className={cn('relative w-full overflow-hidden rounded-full bg-surface-4 transition-[height] duration-150', drag !== null ? 'h-2' : 'h-1 group-hover:h-1.5')}>
          <div className="absolute inset-y-0 left-0 rounded-full bg-ink-2/40" style={{ width: `${Math.round(buffered * 100)}%` }} />
          <div
            className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-accent"
            style={{ transform: `scaleX(${ratio})`, transition: drag !== null ? 'none' : 'transform 0.25s linear' }}
          />
        </div>
        <div
          aria-hidden
          className={cn('absolute top-1/2 size-4 -translate-y-1/2 rounded-full bg-white shadow-2 transition-opacity duration-150', drag !== null || known ? 'opacity-100' : 'opacity-0')}
          style={{ left: `calc(${ratio * 100}% - ${ratio * 16}px)`, transition: drag !== null ? 'none' : 'left 0.25s linear' }}
        />
      </div>
      {times && (
        <div className="-mt-1 flex justify-between text-[12px] tabular-nums text-ink-2" aria-hidden>
          <span>{formatDuration(shown * 1000)}</span>
          <span>{known ? `-${formatDuration(Math.max(0, max - shown) * 1000)}` : '--:--'}</span>
        </div>
      )}
    </div>
  );
}
