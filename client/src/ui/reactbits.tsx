import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

/**
 * Small, dependency-free takes on the ReactBits effects this app can afford: they are
 * pointer/transform/opacity only, they never run a render loop, and every one of them
 * degrades to something plain when the listener prefers reduced motion or is on a
 * touch screen. Nothing here is required for the page to work.
 */

interface SpotlightProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** The colour of the light, as an `R G B` triplet. */
  color?: string;
  /** 0–1 */
  intensity?: number;
}

/** A card that catches a soft light under the pointer. */
export function SpotlightCard({ children, className, color, intensity = 0.22, style, ...rest }: SpotlightProps) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      {...rest}
      onPointerMove={(event) => {
        const node = ref.current;
        if (!node) return;
        const box = node.getBoundingClientRect();
        node.style.setProperty('--mx', `${event.clientX - box.left}px`);
        node.style.setProperty('--my', `${event.clientY - box.top}px`);
      }}
      className={cn('spotlight-card', className)}
      style={{ '--spotlight-color': color, '--spotlight-strength': intensity, ...style } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** A big number that counts up once, when it arrives. */
export function CountUp({ value, duration = 900, format, className }: { value: number; duration?: number; format?: (value: number) => string; className?: string }) {
  const [shown, setShown] = useState(0);
  const done = useRef(false);
  useEffect(() => {
    if (done.current) {
      setShown(value);
      return;
    }
    done.current = true;
    if (typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      // easeOutCubic: quick enough to feel live, slow enough to read.
      const eased = 1 - (1 - progress) ** 3;
      setShown(value * eased);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, duration]);
  const text = format ? format(shown) : Math.round(shown).toLocaleString();
  return <span className={cn('tabular-nums', className)}>{text}</span>;
}

/** Animated gradient text, for an eyebrow that should feel alive. */
export function ShinyText({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('shiny-text', className)}>{children}</span>;
}

/** A track that scrolls forever; the second copy is hidden from assistive tech. */
export function Marquee({ children, className, speed = 38 }: { children: ReactNode; className?: string; speed?: number }) {
  return (
    <div className={cn('marquee', className)}>
      <div className="marquee-track" style={{ animationDuration: `${speed}s` }}>
        <div className="flex shrink-0 items-center gap-2 pr-2">{children}</div>
        <div aria-hidden className="flex shrink-0 items-center gap-2 pr-2">
          {children}
        </div>
      </div>
    </div>
  );
}

/** A 3D tilt that follows the pointer, disabled for touch and reduced motion. */
export function Tilt({ children, className, max = 5 }: { children: ReactNode; className?: string; max?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      className={cn('tilt', className)}
      onPointerMove={(event) => {
        if (event.pointerType !== 'mouse') return;
        const node = ref.current;
        if (!node) return;
        const box = node.getBoundingClientRect();
        const x = (event.clientX - box.left) / box.width - 0.5;
        const y = (event.clientY - box.top) / box.height - 0.5;
        node.style.transform = `perspective(900px) rotateX(${-y * max}deg) rotateY(${x * max}deg) translateZ(0)`;
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse') return;
        if (ref.current) ref.current.style.transform = '';
      }}
    >
      {children}
    </div>
  );
}
