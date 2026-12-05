import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Card } from './card';

/** A number that matters, with a label, a hint and an icon. */
export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = 'neutral',
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode;
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';
  className?: string;
}) {
  const tones = {
    neutral: 'bg-surface-2 text-ink-1',
    accent: 'bg-accent-soft text-accent-text',
    ok: 'bg-ok/15 text-ok',
    warn: 'bg-warn/15 text-warn',
    danger: 'bg-danger/15 text-danger',
  } as const;
  return (
    <Card className={cn('relative overflow-hidden p-4', className)}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-ink-2">{label}</p>
        {icon && <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg', tones[tone])}>{icon}</span>}
      </div>
      <p className="mt-2 truncate text-[24px] font-bold leading-none tabular-nums tracking-tight">{value}</p>
      {hint && <p className="mt-2 truncate text-[11.5px] text-ink-2">{hint}</p>}
    </Card>
  );
}
