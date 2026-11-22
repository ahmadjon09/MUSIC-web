import { t } from '../lib/i18n';
import { LoaderCircle } from 'lucide-react';
import { cn } from '../lib/cn';

export function Spinner({ size = 22, className, label = t("Loading") }: { size?: number; className?: string; label?: string }) {
  return (
    <span role="status" aria-label={label} className={cn('inline-grid place-items-center text-ink-2', className)}>
      <LoaderCircle size={size} className="animate-spin" aria-hidden />
    </span>
  );
}

/** A block-level loading placeholder with a fixed height, so nothing jumps when content arrives. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('skeleton', className)} />;
}
