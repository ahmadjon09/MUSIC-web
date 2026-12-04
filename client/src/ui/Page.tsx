import { useEffect, type ReactNode } from 'react';
import { t } from '../lib/i18n';
import { cn } from '../lib/cn';
import { useSiteMetadata } from '../lib/seo';

/** The browser tab / task switcher title: what screen this is. */
export function usePageTitle(title: string): void {
  useSiteMetadata();
  useEffect(() => {
    const fullTitle = title ? `${title} · Auralis` : t('Auralis — music, everywhere');
    document.title = fullTitle;
    const canonical = `${location.origin}${location.pathname}`;
    const ensureMeta = (key: string, value: string, property = false) => {
      const attr = property ? 'property' : 'name';
      const element = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`) ?? document.head.appendChild(document.createElement('meta'));
      element.setAttribute(attr, key); element.content = value;
    };
    const description = t('Listen on Auralis') + (title ? ` · ${title}` : '');
    ensureMeta('description', description);
    ensureMeta('og:site_name', 'Auralis', true);
    ensureMeta('og:title', fullTitle, true);
    ensureMeta('og:description', description, true);
    ensureMeta('og:url', canonical, true);
    const match = /^\/(track|playlist|artist)\/([A-Za-z0-9_-]+)$/.exec(location.pathname);
    const ogType = match?.[1] === 'track' ? 'music.song' : match?.[1] === 'playlist' ? 'music.playlist' : match?.[1] === 'artist' ? 'profile' : 'website';
    ensureMeta('og:type', ogType, true);
    const apiBase = (__API_BASE__ || location.origin).replace(/\/$/, '');
    const image = `${apiBase}/api/v1/og.png${match && !match[2]!.startsWith('pl_') ? `?kind=${match[1]}&id=${match[2]}&v=2` : '?v=2'}`;
    ensureMeta('og:image', image, true);
    ensureMeta('twitter:card', 'summary_large_image');
    ensureMeta('twitter:title', fullTitle);
    ensureMeta('twitter:description', description);
    ensureMeta('twitter:image', image);
    ensureMeta('robots', /^\/(profile|library|admin)/.test(location.pathname) || match?.[2]?.startsWith('pl_') ? 'noindex,follow' : 'index,follow');
    const link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]') ?? document.head.appendChild(document.createElement('link'));
    link.rel = 'canonical'; link.href = canonical;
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
