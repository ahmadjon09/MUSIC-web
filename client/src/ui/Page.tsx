import { t } from '../lib/i18n';
import { useEffect, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePageMetadata, useSiteMetadata, type PageMetadata } from '../lib/seo';

/**
 * The browser tab, the share card and the crawler's view of this screen: one call.
 *
 * `usePageTitle` is the short form used by screens that only have a heading. Detail
 * screens pass keywords and schema through the same options object.
 */
export function usePageTitle(title: string, options: Omit<Partial<PageMetadata>, 'title'> = {}): void {
  useSiteMetadata();
  const description = options.description ?? `${t('Listen on Auralis')}${title ? ` · ${title}` : ''}`;
  const path = options.path ?? (typeof location === 'undefined' ? '/' : location.pathname);
  usePageMetadata({
    ...options,
    title: title || t('Auralis — music, everywhere'),
    description,
    path,
  });
  useEffect(() => {
    if (title) document.title = `${title} · Auralis`;
  }, [title]);
}

/** The big heading at the top of a root screen, with room for actions on the right. */
export function PageHeader({
  title,
  sub,
  actions,
  className,
  eyebrow,
}: {
  title: string;
  sub?: string;
  actions?: ReactNode;
  className?: string;
  eyebrow?: string;
}) {
  return (
    <header className={cn('page-heading relative isolate flex items-end gap-3 px-4 pb-4 pt-[calc(var(--sat)+24px)]', className)}>
      <div className="relative min-w-0 flex-1">
        {eyebrow && <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-accent-text">{eyebrow}</p>}
        <h1 className="page-heading-title truncate text-[30px] font-extrabold leading-tight tracking-[-0.04em] sm:text-[34px]">{title}</h1>
        {sub && <p className="mt-1 max-w-[44rem] text-[14px] leading-relaxed text-ink-1 sm:text-[15px]">{sub}</p>}
      </div>
      {actions}
    </header>
  );
}
