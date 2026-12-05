import { t } from '../lib/i18n';
import { useEffect, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Aura } from './Aura';
import { CountUp, ShinyText } from './reactbits';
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
    <header className={cn('flex items-end gap-3 px-4 pb-3 pt-[calc(var(--sat)+20px)]', className)}>
      <div className="min-w-0 flex-1">
        {eyebrow && <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-text">{eyebrow}</p>}
        <h1 className="truncate text-[28px] font-bold leading-tight tracking-tight">{title}</h1>
        {sub && <p className="mt-0.5 text-[14px] leading-snug text-ink-1">{sub}</p>}
      </div>
      {actions}
    </header>
  );
}

export interface HeroStat {
  label: string;
  value: number | string;
  /** Small line under a numeric value. */
  hint?: string;
}

/**
 * The top of a page: an editorial header with an optional cover behind it, the page's
 * own colour, and the numbers that describe it. It replaces four copies of "an h1 and a
 * sentence" with one place to get the spacing, safe areas and type scale right.
 */
export function PageHero({
  eyebrow,
  title,
  sub,
  actions,
  stats,
  image,
  aura = '232 163 61',
  children,
  className,
}: {
  eyebrow?: string;
  title: string;
  sub?: string;
  actions?: ReactNode;
  stats?: HeroStat[];
  /** Already sanitised by the caller. */
  image?: string | null;
  aura?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('page-hero relative isolate overflow-hidden border-b border-line', className)}>
      {image && (
        <img
          src={image}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full scale-125 object-cover opacity-30 blur-3xl"
        />
      )}
      <Aura color={aura} intensity={0.55} seed={title} />
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-bg/55 to-bg" />
      <div className="relative px-4 pb-5 pt-[calc(var(--sat)+20px)] md:px-6 md:pb-7 md:pt-9">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="min-w-0">
            {eyebrow && (
              <p className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.18em] text-accent-text">
                <span aria-hidden className="size-1.5 rounded-full bg-accent shadow-[0_0_10px_var(--c-accent)]" />
                <ShinyText>{eyebrow}</ShinyText>
              </p>
            )}
            <h1 className="max-w-[16ch] text-[34px] font-bold leading-[1.05] tracking-[-0.03em] md:text-[48px]">{title}</h1>
            {sub && <p className="mt-2 max-w-[52ch] text-[14.5px] leading-snug text-ink-1 md:text-[15.5px]">{sub}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2 md:justify-end">{actions}</div>}
        </div>

        {stats && stats.length > 0 && (
          <dl className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label} className="rounded-xl border border-line bg-surface-1/70 px-3.5 py-2.5 backdrop-blur-sm">
                <dd className="text-[21px] font-bold leading-none tracking-tight">
                  {typeof stat.value === 'number' ? <CountUp value={stat.value} format={(n) => Math.round(n).toLocaleString()} /> : stat.value}
                </dd>
                <dt className="mt-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-2">{stat.label}</dt>
                {stat.hint && <p className="mt-0.5 truncate text-[11px] text-ink-2">{stat.hint}</p>}
              </div>
            ))}
          </dl>
        )}
        {children}
      </div>
    </section>
  );
}
