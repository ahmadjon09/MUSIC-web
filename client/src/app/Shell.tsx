import { t } from '../lib/i18n';
import { useAccount } from '../stores/account';
import { CONSENT_KEY, guestAccepted } from '../lib/consent';
import { useLocale } from '../lib/i18n';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { MiniPlayer } from '../player/MiniPlayer';
import { PlayerBar } from '../player/PlayerBar';
import { ModalHost } from '../modals/ModalHost';
import { useModals } from '../modals/useModals';
import { usePlayer } from '../stores/player';
import { usePrefs } from '../stores/prefs';
import { ScrollerContext } from '../ui/scroller';
import { Skeleton } from '../ui/Spinner';
import { ToastHost } from '../ui/ToastHost';
import { ErrorBoundary } from './ErrorBoundary';
import { RouteProgress, SideNav, TabBar } from './Navigation';
import { OfflineBanner } from './OfflineBanner';
import { ScrollManager } from './ScrollManager';

/** A phone's keyboard is up while a text field has focus. The bars step aside so the field keeps its room. */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const typing = (el: Element | null) => el instanceof HTMLElement && (el.matches('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea') || el.isContentEditable);
    const onIn = (event: FocusEvent) => {
      clearTimeout(timer);
      if (typing(event.target as Element) && window.innerWidth < 768) setOpen(true);
    };
    const onOut = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setOpen(typing(document.activeElement) && window.innerWidth < 768), 120);
    };
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
      clearTimeout(timer);
    };
  }, []);
  return open;
}

function PageFallback() {
  return (
    <div aria-busy className="px-4 pt-6" role="status" aria-label={t("Loading")}>
      <Skeleton className="h-8 w-40" />
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i}>
            <Skeleton className="aspect-square w-full" />
            <Skeleton className="mt-2 h-3.5 w-4/5 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The frame every screen lives in: navigation, the one scrolling area, the player, and
 * the layers that sit above it (modals, notifications). It is mounted once and never
 * unmounts, so the music, the scroll position of the tab you left and every open
 * sheet are untouched by moving around.
 */
export function Shell() {
  const language = useLocale((s) => s.language);
  return <ShellContent key={language} />;
}

function ShellContent() {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const playerOn = usePlayer((state) => state.queue.length > 0);
  const keyboard = useKeyboardOpen();
  const { pathname } = useLocation();
  // The page behind a modal is inert. Derived from the address, so it lifts in the very
  // commit that closes the modal: focus can then return to the control that opened it.
  const modals = useModals();
  const modalOpen = modals.stack.length > 0;
  const user = useAccount((s) => s.user);
  const openRef = useRef(modals.open);
  openRef.current = modals.open;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || modalOpen) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const command = (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k';
      const slash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!command && !slash) return;
      event.preventDefault();
      openRef.current('search');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen]);
  const sidebarPref = usePrefs((s) => s.sidebarOpen);
  const sidebarState = sidebarPref === null ? 'auto' : sidebarPref ? 'open' : 'closed';
  useEffect(() => {
    document.documentElement.lang = useLocale.getState().language;
    let accepted = guestAccepted();
    try { accepted ||= Boolean(sessionStorage.getItem(CONSENT_KEY)); } catch { /* Storage blocked. */ }
    if (!user && !accepted && !/^\/(terms|privacy|about|dmca)/.test(pathname) && !modalOpen) modals.open('consent');
  }, [user, pathname, modalOpen, modals]);

  return (
    <ScrollerContext.Provider value={scroller}>
      <div id="app" inert={modalOpen || undefined} className="app bg-bg text-ink-0" data-player={playerOn ? 'on' : 'off'} data-keyboard={keyboard ? 'open' : 'closed'} data-sidebar={sidebarState}>
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[110] focus:rounded-lg focus:bg-accent focus:px-4 focus:py-3 focus:font-semibold focus:text-accent-ink">
          {t("Skip to content")}</a>
        <SideNav />
        <div className="relative flex min-h-0 min-w-0 flex-col [grid-area:main]">
          <OfflineBanner />
          <main id="main" ref={setScroller} tabIndex={-1} className="scroller relative min-h-0 flex-1" style={{ paddingBottom: 'var(--pad-bottom)' }}>
            <ErrorBoundary resetKey={pathname}>
              <Suspense fallback={<PageFallback />}>
                <div key={pathname} className="page-enter mx-auto w-full max-w-[1200px]">
                  <Outlet />
                </div>
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
        <div className="[grid-area:player]">
          <PlayerBar />
        </div>
        <MiniPlayer />
        <TabBar />
      </div>
      <RouteProgress />
      <ScrollManager />
      <ModalHost />
      <ToastHost />
    </ScrollerContext.Provider>
  );
}
