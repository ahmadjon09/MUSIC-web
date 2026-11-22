import { t } from '../lib/i18n';
import { ChevronRight } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';

interface ShelfProps {
  title: string;
  /** Where "See all" goes. */
  to?: string;
  children: ReactNode;
  className?: string;
}

/**
 * A titled row that scrolls sideways. Items snap, momentum is native, and the row bleeds
 * to the screen edge so it is obvious that more is off to the side.
 */
export function Shelf({ title, to, children, className }: ShelfProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('mt-7', className)}>
      <div className="mb-3 flex items-center justify-between gap-3 px-4">
        <h2 id={id} className="text-[20px] font-bold leading-tight tracking-tight">
          {title}
        </h2>
        {to && (
          <Link to={to} className="-mr-2 inline-flex min-h-11 items-center gap-0.5 rounded-full px-2 text-[14px] font-semibold text-ink-1 hover:text-ink-0">
            {t("See all")}<ChevronRight size={16} aria-hidden />
          </Link>
        )}
      </div>
      <div className="hscroll scroll-px-4 gap-3 px-4 pb-1" role="list">
        {children}
      </div>
    </section>
  );
}

/** A shelf item with a fixed width, so cards never stretch to fill the row. */
export function ShelfItem({ children }: { children: ReactNode }) {
  return (
    <div role="listitem" className="w-[148px] shrink-0 snap-start min-[400px]:w-[160px] md:w-[176px]">
      {children}
    </div>
  );
}
