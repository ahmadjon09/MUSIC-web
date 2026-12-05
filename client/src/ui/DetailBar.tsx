import { t } from '../lib/i18n';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { cn } from '../lib/cn';
import { IconButton } from './Button';
import { useScroller } from './scroller';

/**
 * Go back inside the app. If this page was opened directly (a shared link, a refresh
 * that kept no history), there is nothing behind it, and `navigate(-1)` would leave the
 * app. Then the button goes to `fallback` instead, so the on-screen Back never exits.
 */
export function useGoBack(fallback = '/') {
  const navigate = useNavigate();
  return () => {
    const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (index > 0) navigate(-1);
    else navigate(fallback, { replace: true });
  };
}

export function BackButton({ fallback = '/', className }: { fallback?: string; className?: string }) {
  const goBack = useGoBack(fallback);
  return (
    <IconButton label={t("Back")} onClick={goBack} className={className}>
      <ChevronLeft size={26} aria-hidden />
    </IconButton>
  );
}

/**
 * The bar across the top of a detail page: Back on the left, actions on the right, and
 * the page title fading in once the big heading has scrolled out of view. It floats over
 * the cover at first (transparent) and turns into a frosted bar as the page moves under it.
 */
export function DetailBar({ title, trailing, fallback }: { title: string; trailing?: ReactNode; fallback?: string }) {
  const scroller = useScroller();
  const [solid, setSolid] = useState(false);
  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      setSolid(scroller.scrollTop > 180);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [scroller]);
  return (
    <div
      className={cn(
        'detail-bar sticky top-0 z-header flex min-h-14 items-center gap-1 px-2 transition-[background-color,box-shadow] duration-200',
        'pt-[var(--sat)] pl-[calc(0.5rem+var(--sal))] pr-[calc(0.5rem+var(--sar))]',
        solid ? 'glass shadow-1' : 'bg-transparent',
      )}
    >
      <BackButton fallback={fallback} className={solid ? '' : 'bg-bg/60 backdrop-blur'} />
      <p aria-hidden={!solid} className={cn('min-w-0 flex-1 truncate px-2 text-[16px] font-semibold transition-opacity duration-200', solid ? 'opacity-100' : 'opacity-0')}>
        {title}
      </p>
      {trailing}
    </div>
  );
}
