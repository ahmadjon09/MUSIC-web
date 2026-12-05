import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

type BadgeVariant = 'default' | 'secondary' | 'outline' | 'accent' | 'success' | 'warning' | 'danger';

const VARIANTS: Record<BadgeVariant, string> = {
  default: 'border-transparent bg-surface-3 text-ink-0',
  secondary: 'border-transparent bg-surface-2 text-ink-1',
  outline: 'border-line-strong bg-transparent text-ink-1',
  accent: 'border-transparent bg-accent-soft text-accent-text',
  success: 'border-transparent bg-ok/15 text-ok',
  warning: 'border-transparent bg-warn/15 text-warn',
  danger: 'border-transparent bg-danger/15 text-danger',
};

/** A small, quiet label: status, role, a count. */
export function Badge({ variant = 'default', className, ...rest }: HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-semibold leading-none tracking-wide',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  );
}
