import type { CSSProperties } from 'react';
import { cn } from '../lib/cn';

interface AuraProps {
  /** `R G B` triplet, usually from `useArtworkAura`. */
  color: string;
  className?: string;
  /** 0–1; how loudly the colour speaks. */
  intensity?: number;
  /** Re-seeds the drifting blobs so two cards never move in lockstep. */
  seed?: string;
}

/**
 * The colour of the cover, spilled behind the content: three soft blobs that drift
 * very slowly. It is decorative, skipped by the compositor when off screen, and still
 * for anyone who asked for reduced motion (the global rule handles that).
 */
export function Aura({ color, className, intensity = 0.5, seed = '' }: AuraProps) {
  const offset = seed ? (seed.charCodeAt(0) % 7) : 0;
  return (
    <div
      aria-hidden
      data-aura
      className={cn('aura pointer-events-none absolute inset-0 overflow-hidden', className)}
      style={
        {
          '--aura': color,
          '--aura-strength': intensity,
          '--aura-delay': `-${offset}s`,
        } as CSSProperties
      }
    >
      <span className="aura-blob aura-blob-a" />
      <span className="aura-blob aura-blob-b" />
      <span className="aura-grain" />
    </div>
  );
}
