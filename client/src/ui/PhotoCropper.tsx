import { t } from '../lib/i18n';
import { Minus, Move, Plus } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import {
  backgroundStyle,
  centreOf,
  cropFromCentre,
  MAX_ZOOM,
  MIN_ZOOM,
  type Crop,
  type Size,
} from '../features/crop';
import { cn } from '../lib/cn';

/**
 * The square cropper behind every profile photo.
 *
 * A photo sits behind a round hole; drag it to move, pinch or use the slider (and the
 * arrow keys) to zoom. The numbers it hands back are the ones the API stores, so what
 * is framed here is exactly what is cut on the server from the full-resolution file.
 *
 * Touches are handled as pointers, so a finger, a pen and a mouse behave the same, and
 * two fingers pinch. The zoom control is a real `<input type=range>`: it announces
 * itself, works with a keyboard and gives the same value a screen reader can read.
 */
export function PhotoCropper({
  src,
  image,
  crop,
  onChange,
  className,
  label = t("Photo"),
}: {
  /** Object URL of the picked file. */
  src: string;
  image: Size;
  crop: Crop;
  onChange: (crop: Crop) => void;
  className?: string;
  label?: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ panX: number; panY: number; zoom: number; spread: number; centre: { x: number; y: number } } | null>(null);

  // The frame is square and sized by CSS; read it so the maths uses real pixels.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setBox(el.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);

  const zoom = useMemo(() => 1 / crop.side, [crop.side]);
  const centre = useMemo(() => centreOf(crop, image), [crop, image]);
  const style = useMemo(() => backgroundStyle(crop, image, box || 1), [crop, image, box]);

  const apply = useCallback(
    (panX: number, panY: number, nextZoom: number) => {
      onChange(cropFromCentre(panX, panY, nextZoom, image));
    },
    [image, onChange],
  );

  const spreadOf = (): number => {
    const [a, b] = [...pointers.current.values()];
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button > 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const first = pointers.current.values().next().value as { x: number; y: number } | undefined;
    gesture.current = {
      panX: centre.panX,
      panY: centre.panY,
      zoom,
      spread: spreadOf(),
      centre: first ?? { x: event.clientX, y: event.clientY },
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId) || !gesture.current) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const started = gesture.current;
    const size = box || 1;

    if (pointers.current.size >= 2) {
      // Pinch: the distance between the fingers scales the zoom.
      const spread = spreadOf();
      if (started.spread > 0 && spread > 0) {
        apply(started.panX, started.panY, started.zoom * (spread / started.spread));
      }
      return;
    }

    const dx = (event.clientX - started.centre.x) / size;
    const dy = (event.clientY - started.centre.y) / size;
    // Dragging right shows the part of the photo that is to the left, so the square moves left.
    apply(started.panX - dx, started.panY - dy, started.zoom);
  };

  const endPointer = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
    else {
      const first = pointers.current.values().next().value as { x: number; y: number } | undefined;
      gesture.current = { panX: centre.panX, panY: centre.panY, zoom, spread: spreadOf(), centre: first ?? { x: 0, y: 0 } };
    }
  };

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(event.deltaY) < 1) return;
    event.preventDefault();
    const step = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    apply(centre.panX, centre.panY, zoom * step);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      const step = 0.04 / zoom;
      apply(centre.panX + move[0] * step, centre.panY + move[1] * step, zoom);
      return;
    }
    if (event.key === '+' || event.key === '=') apply(centre.panX, centre.panY, zoom * 1.15);
    else if (event.key === '-') apply(centre.panX, centre.panY, zoom / 1.15);
  };

  const setZoom = (next: number) => apply(centre.panX, centre.panY, next);

  return (
    <div className={className}>
      <div
        ref={frame}
        role="application"
        aria-label={t("{label}: drag to reposition, pinch or use the slider to zoom", { label })}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        onDoubleClick={() => apply(centre.panX, centre.panY, zoom > 1.6 ? MIN_ZOOM : 2)}
        className="relative mx-auto aspect-square w-full max-w-[min(76vw,320px)] cursor-grab touch-none overflow-hidden rounded-full bg-surface-3 shadow-2 outline-none ring-1 ring-line-strong active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-accent"
      >
        <div
          aria-hidden
          className="absolute inset-0"
          style={{ backgroundImage: `url("${src}")`, backgroundRepeat: 'no-repeat', ...style }}
        />
        {/* The hole is the frame itself; these corners hint that the whole circle is the crop. */}
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-white/70 ring-inset" />
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-white/15" />
        <span aria-hidden className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-white/15" />
        <span className="pointer-events-none absolute bottom-2 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white">
          <Move size={12} aria-hidden />
          {t("Drag to move")}</span>
      </div>

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          aria-label={t("Zoom out")}
          onClick={() => setZoom(zoom / 1.2)}
          disabled={zoom <= MIN_ZOOM + 0.001}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-2 text-ink-0 transition-colors hover:bg-surface-3 disabled:opacity-40"
        >
          <Minus size={18} aria-hidden />
        </button>
        <input
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={0.01}
          value={Math.min(MAX_ZOOM, zoom)}
          onChange={(event) => setZoom(Number(event.target.value))}
          aria-label={t("Zoom")}
          className="h-10 flex-1 accent-accent"
        />
        <button
          type="button"
          aria-label={t("Zoom in")}
          onClick={() => setZoom(zoom * 1.2)}
          disabled={zoom >= MAX_ZOOM - 0.001}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-2 text-ink-0 transition-colors hover:bg-surface-3 disabled:opacity-40"
        >
          <Plus size={18} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** A small round preview of exactly what will be saved. */
export function CropPreview({ src, image, crop, size = 64, className }: {
  src: string;
  image: Size;
  crop: Crop;
  size?: number;
  className?: string;
}) {
  const style = backgroundStyle(crop, image, size);
  return (
    <span
      aria-hidden
      className={cn('block shrink-0 overflow-hidden rounded-full bg-surface-3', className)}
      style={{ width: size, height: size, backgroundImage: `url("${src}")`, backgroundRepeat: 'no-repeat', ...style }}
    />
  );
}

export type { Crop, Size };
