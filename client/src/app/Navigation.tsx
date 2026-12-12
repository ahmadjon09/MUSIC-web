import { t } from '../lib/i18n';
import {
  Activity,
  CircleUser,
  Compass,
  Gauge,
  House,
  Languages,
  Library,
  ListMusic,
  Mic,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigation } from 'react-router';
import { cn } from '../lib/cn';
import { PingBadge } from '../ui/PingBadge';
import { TABS } from '../lib/nav';
import { preloadRoute } from './routes';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { useLibrary } from '../stores/library';
import { usePrefs } from '../stores/prefs';
import { useTheme } from '../theme';
import { Avatar } from '../ui/Avatar';
import { useScroller } from '../ui/scroller';

const TAB_ICONS: Record<(typeof TABS)[number]['icon'], LucideIcon> = { home: House, search: Search, mic: Mic, library: Library, user: CircleUser };

/** A thin bar across the very top while the next screen's code is on its way. */
export function RouteProgress() {
  const busy = useNavigation().state !== 'idle';
  if (!busy) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-[90] h-0.5 bg-transparent">
      <div className="h-full origin-left bg-accent" style={{ animation: 'route-progress 1.2s var(--ease-out) forwards' }} />
    </div>
  );
}

/**
 * The bottom tab bar on a phone. Each tab is a real link, so switching tabs is
 * history: Back returns to the previous tab. Tapping the tab you are already on goes to
 * the top of it instead of adding a history entry.
 */
export function TabBar() {
  const { pathname } = useLocation();
  const scroller = useScroller();
  const user = useAccount((s) => s.user);
  return (
    <nav
      aria-label={t("Main")}
      className="tabbar glass fixed inset-x-0 bottom-0 z-nav flex border-t border-line md:hidden"
      style={{ height: 'calc(var(--tab-h) + var(--sab))', paddingBottom: 'var(--sab)', paddingLeft: 'var(--sal)', paddingRight: 'var(--sar)' }}
    >
      {TABS.map((tab) => {
        const Icon = TAB_ICONS[tab.icon];
        const active = tab.match(pathname);
        return (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.to === '/'}
            aria-current={active ? 'page' : undefined}
            onPointerEnter={() => preloadRoute(tab.to)}
            onTouchStart={() => preloadRoute(tab.to)}
            onClick={(event) => {
              if (pathname === tab.to) {
                event.preventDefault();
                scroller?.scrollTo({ top: 0, behavior: 'smooth' });
              }
            }}
            className={cn('flex min-w-0 flex-1 select-none flex-col items-center justify-center gap-0.5 transition-colors active:scale-95', active ? 'text-accent-text' : 'text-ink-2')}
          >
            {tab.icon === 'user' && user ? <Avatar /> : <Icon size={24} strokeWidth={active ? 2.4 : 2} aria-hidden />}
            <span className="text-[11px] font-semibold leading-none">{t(tab.label)}</span>
          </NavLink>
        );
      })}
    </nav>
  );
}

function useWideDesktop(): boolean {
  const [wide, setWide] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1280 : true));
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return wide;
}

function SideLink({ to, label, icon: Icon, end, expanded }: { to: string; label: string; icon: LucideIcon; end?: boolean; expanded: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      title={t(label)}
      onPointerEnter={() => preloadRoute(to)}
      onFocus={() => preloadRoute(to)}
      className={({ isActive }) =>
        cn(
          'flex min-h-12 items-center gap-4 rounded-lg px-3 text-[15px] font-semibold transition-colors',
          expanded ? 'justify-start' : 'justify-center',
          isActive ? 'bg-surface-3 text-ink-0' : 'text-ink-1 hover:bg-surface-2 hover:text-ink-0',
        )
      }
    >
      <Icon size={24} aria-hidden className="shrink-0" />
      {expanded ? <span className="truncate">{t(label)}</span> : <span className="sr-only">{t(label)}</span>}
    </NavLink>
  );
}

/** The navigation on a tablet or desktop with an open/close sidebar toggle. */
export function SideNav() {
  const playlists = useLibrary((s) => s.playlists);
  const resolved = useTheme((s) => s.resolved);
  const user = useAccount((s) => s.user);
  const { open } = useModals();
  const wide = useWideDesktop();
  const sidebarPref = usePrefs((s) => s.sidebarOpen);
  const toggleSidebar = usePrefs((s) => s.toggleSidebar);
  const expanded = sidebarPref === null ? wide : sidebarPref;

  return (
    <nav aria-label={t("Main")} className="scroller hidden min-h-0 flex-col overflow-y-auto border-r border-line bg-surface-1 px-2 pb-2 pt-[calc(var(--sat)+12px)] [grid-area:nav] md:flex">
      <div className={cn('mb-3 flex min-h-12 items-center gap-2 px-1', expanded ? 'justify-between' : 'flex-col justify-center')}>
        <Link to="/" className={cn('flex min-h-11 items-center gap-3 px-1', expanded ? 'min-w-0 justify-start' : 'justify-center')} aria-label={t("KYUM home")}>
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-ink">
            <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
              <g fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                <path d="M7 15v3M11.5 11v10M16 7v18M20.5 12v8M25 15v3" />
              </g>
            </svg>
          </span>
          {expanded && <span className="truncate text-[20px] font-bold tracking-tight">{t("KYUM")}</span>}
        </Link>
        <button
          type="button"
          onClick={() => toggleSidebar(expanded)}
          title={expanded ? t("Close sidebar") : t("Open sidebar")}
          aria-label={expanded ? t("Close sidebar") : t("Open sidebar")}
          aria-expanded={expanded}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-0"
        >
          {expanded ? <PanelLeftClose size={19} aria-hidden /> : <PanelLeftOpen size={19} aria-hidden />}
        </button>
      </div>

      <ul className="shrink-0 space-y-1">
        <li><SideLink to="/" label={t("Home")} icon={House} end expanded={expanded} /></li>
        <li><SideLink to="/search" label={t("Search")} icon={Search} expanded={expanded} /></li>
        <li><SideLink to="/charts" label={t("Charts")} icon={TrendingUp} expanded={expanded} /></li>
        <li><SideLink to="/genres" label={t("Genres")} icon={Compass} expanded={expanded} /></li>
        <li><SideLink to="/recognize" label={t("Listen")} icon={Mic} expanded={expanded} /></li>
        <li><SideLink to="/library" label={t("Library")} icon={Library} expanded={expanded} /></li>
      </ul>

      {expanded ? (
        <div className="mt-3 shrink-0 flex-1 border-t border-line pt-3">
          <p className="px-3 pb-1 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-2">{t("Playlists")}</p>
          {playlists.length === 0 ? (
            <p className="px-3 py-2 text-[13px] leading-snug text-ink-2">{t("Playlists you make appear here.")}</p>
          ) : (
            <ul>
              {playlists.map((playlist) => (
                <li key={playlist.id}>
                  <NavLink to={`/playlist/${playlist.id}`} className={({ isActive }) => cn('flex min-h-11 items-center gap-3 rounded-lg px-3 text-[14px]', isActive ? 'bg-surface-3 font-semibold' : 'text-ink-1 hover:bg-surface-2')}>
                    <ListMusic size={18} aria-hidden className="shrink-0 text-ink-2" />
                    <span className="truncate">{playlist.name}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex-1" />
      )}

      <button type="button" onClick={() => open('language')} title={t("Language")} className={cn('mt-3 flex min-h-11 w-full shrink-0 items-center gap-4 rounded-lg px-3 text-[14px] font-medium text-ink-1 hover:bg-surface-2', expanded ? 'justify-start' : 'justify-center')}>
        <Languages size={22} aria-hidden className="shrink-0" />
        {expanded ? <span>{t("Language")}</span> : <span className="sr-only">{t("Language")}</span>}
      </button>
      <div className="mt-2 flex shrink-0 justify-center border-t border-line pt-2">
        {expanded ? (
          <PingBadge className="w-full justify-start" />
        ) : (
          <PingBadge compact />
        )}
      </div>
      <ul className="mt-2 shrink-0 space-y-1 border-t border-line pt-2">
        <li>
          <NavLink to="/profile" title={user ? user.display_name : t("Sign in")} className={({ isActive }) => cn('flex min-h-12 items-center gap-4 rounded-lg px-3 text-[15px] font-semibold', expanded ? 'justify-start' : 'justify-center', isActive ? 'bg-surface-3' : 'text-ink-1 hover:bg-surface-2')}>
            <Avatar size={26} />
            {expanded ? <span className="truncate">{user ? user.display_name : t("Sign in")}</span> : <span className="sr-only">{user ? user.display_name : t("Sign in")}</span>}
          </NavLink>
        </li>
        <li>
          <button type="button" onClick={() => open('quality')} title={t("Audio quality")} className={cn('flex min-h-11 w-full items-center gap-4 rounded-lg px-3 text-[14px] font-medium text-ink-1 hover:bg-surface-2', expanded ? 'justify-start' : 'justify-center')}>
            <Gauge size={22} aria-hidden className="shrink-0" />
            {expanded ? <span>{t("Audio quality")}</span> : <span className="sr-only">{t("Audio quality")}</span>}
          </button>
        </li>
        <li>
          <NavLink to="/status" title={t("Status")} className={({ isActive }) => cn('flex min-h-11 items-center gap-4 rounded-lg px-3 text-[14px] font-medium', expanded ? 'justify-start' : 'justify-center', isActive ? 'bg-surface-3' : 'text-ink-1 hover:bg-surface-2')}>
            <Activity size={22} aria-hidden />
            {expanded ? <span>{t("Status")}</span> : <span className="sr-only">{t("Status")}</span>}
          </NavLink>
        </li>
        <li>
          <button type="button" onClick={() => open('theme')} title={t("Appearance")} className={cn('flex min-h-11 w-full items-center gap-4 rounded-lg px-3 text-[14px] font-medium text-ink-1 hover:bg-surface-2', expanded ? 'justify-start' : 'justify-center')}>
            {resolved === 'dark' ? <Moon size={22} aria-hidden /> : <Sun size={22} aria-hidden />}
            {expanded ? <span>{t("Appearance")}</span> : <span className="sr-only">{t("Appearance")}</span>}
          </button>
        </li>
      </ul>
    </nav>
  );
}
