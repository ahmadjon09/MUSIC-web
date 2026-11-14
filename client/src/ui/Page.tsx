import { useEffect, type ReactNode } from 'react';
import { cn } from '../lib/cn';

/** The browser tab / task switcher title: what screen this is. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} · Auralis` : 'Auralis — music, everywhere';
  }, [title]);
}

/** The big heading at the top of a root screen, with room for actions on the right. */
export function PageHeader({ title, sub, actions, className }: { title: string; sub?: string; actions?: ReactNode; className?: string }) {
  return (
    <header className={cn('flex items-end gap-3 px-4 pb-3 pt-[calc(var(--sat)+20px)]', className)}>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[28px] font-bold leading-tight tracking-tight">{title}</h1>
        {sub && <p className="mt-0.5 text-[14px] leading-snug text-ink-1">{sub}</p>}
      </div>
      {actions}
    </header>
  );
}
