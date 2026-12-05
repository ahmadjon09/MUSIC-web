import { cn } from '../../lib/cn';

/** A thin progress bar for a value between 0 and 1 (or a 0–100 value). */
export function Progress({ value, className, tone = 'accent', label }: { value: number; className?: string; tone?: 'accent' | 'ok' | 'warn' | 'danger'; label?: string }) {
  const ratio = Math.max(0, Math.min(1, value > 1 ? value / 100 : value));
  const color = tone === 'accent' ? 'bg-accent' : tone === 'ok' ? 'bg-ok' : tone === 'warn' ? 'bg-warn' : 'bg-danger';
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(ratio * 100)}
      aria-label={label}
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-surface-3', className)}
    >
      <div className={cn('h-full origin-left rounded-full transition-[transform] duration-500', color)} style={{ transform: `scaleX(${ratio})` }} />
    </div>
  );
}
