/**
 * The app shell's navigation, in two shapes:
 *
 *  · ≥ lg — a persistent rail that collapses to a 76px icon rail. The choice is
 *    persisted and applied by an inline script in <head>, so the collapsed
 *    width is correct on the very first paint (no layout jump, no flash).
 *  · < lg — a sticky top bar with a hamburger that opens the same navigation as
 *    an off-canvas drawer. The rail itself used to be `hidden lg:flex` with no
 *    alternative, which left Genres, legal pages and the library links
 *    unreachable on a phone.
 *
 * The command palette lives here but renders through a portal, so it works on
 * phones too (it used to mount inside the display:none rail).
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CommandSearch from '../islands/CommandSearch';
import { Icon } from '../islands/Icon';
import { useLibrary } from '../stores/library';
import { api } from '../lib/api';
import { legalNav, normalisePath, primaryNav } from '../lib/nav';

interface Props {
  current: string;
}

type ApiStatus = 'checking' | 'ok' | 'degraded' | 'down';

const STATUS_COLOUR: Record<ApiStatus, string> = {
  ok: 'var(--color-ok)',
  degraded: '#d9a13b',
  down: 'var(--color-danger)',
  checking: 'var(--color-ink-2)',
};

const STATUS_LABEL: Record<ApiStatus, string> = {
  ok: 'API online',
  degraded: 'API degraded',
  down: 'API offline',
  checking: 'Checking API…',
};

const SIDEBAR_KEY = 'auralis.sidebar.v1';

function applyCollapsed(collapsed: boolean) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
  try {
    window.localStorage.setItem(SIDEBAR_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
    /* private mode: the state still holds for this page */
  }
}

function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <a
      href="/"
      className="flex min-w-0 items-center gap-2.5 rounded-lg outline-offset-4"
      aria-label="Auralis home"
    >
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-accent text-[var(--color-accent-ink)]">
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M4 14v-4M8.5 17V7M13 20V4M17.5 16V8M22 13v-2" />
        </svg>
      </span>
      {!compact && (
        <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">Auralis</span>
      )}
    </a>
  );
}

function NavList({
  path,
  onNavigate,
  items = primaryNav,
}: {
  path: string;
  onNavigate?: () => void;
  items?: typeof primaryNav;
}) {
  return (
    <nav aria-label="Main">
      <ul className="space-y-0.5">
        {items.map((item) => {
          const active = item.match(path);
          return (
            <li key={item.href}>
              <a
                href={item.href}
                onClick={onNavigate}
                data-astro-prefetch="viewport"
                aria-current={active ? 'page' : undefined}
                aria-label={item.label}
                className={`sidebar-link flex items-center gap-3 rounded-[9px] px-2.5 py-2 text-[13.5px] transition-colors ${
                  active
                    ? 'bg-surface-2 font-medium text-ink-0'
                    : 'text-ink-1 hover:bg-surface-2 hover:text-ink-0'
                }`}
              >
                <span
                  className={`grid h-7 w-7 shrink-0 place-items-center rounded-[8px] transition-colors ${
                    active ? 'bg-[var(--color-accent-soft)] text-accent' : 'text-ink-2'
                  }`}
                >
                  <Icon name={item.icon} size={18} />
                </span>
                <span className="sidebar-label truncate">{item.label}</span>
                {active && (
                  <span
                    className="sidebar-label ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                    aria-hidden="true"
                  />
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function PlaylistList({ onNavigate }: { onNavigate?: () => void }) {
  const playlists = useLibrary((state) => state.playlists);
  const hydrated = useLibrary((state) => state.hydrated);

  if (!hydrated) {
    return (
      <ul className="space-y-1.5 px-2.5 py-1" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="skeleton h-3" style={{ width: `${68 - i * 9}%` }} />
        ))}
      </ul>
    );
  }

  if (playlists.length === 0) {
    return (
      <p className="px-2.5 py-1.5 text-[12px] leading-relaxed text-ink-2">
        Playlists you create appear here.
      </p>
    );
  }

  return (
    <ul className="space-y-0.5 text-[13px] text-ink-1">
      {playlists.slice(0, 12).map((playlist) => (
        <li key={playlist.id}>
          <a
            href={`/library#playlist-${playlist.id}`}
            onClick={onNavigate}
            className="flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 transition-colors hover:bg-surface-2 hover:text-ink-0"
          >
            <Icon name="library" size={14} className="shrink-0 text-ink-2" />
            <span className="truncate">{playlist.name}</span>
            <span className="ml-auto shrink-0 text-[10.5px] text-ink-2 nums">
              {playlist.trackIds.length}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function StatusRow({ status }: { status: ApiStatus }) {
  return (
    <div
      className="flex items-center gap-2 text-[11px] text-ink-2"
      role="status"
      aria-label={STATUS_LABEL[status]}
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full transition-colors"
        style={{ background: STATUS_COLOUR[status] }}
        aria-hidden="true"
      />
      <span className="sidebar-label" aria-hidden="true">
        {STATUS_LABEL[status]}
      </span>
    </div>
  );
}

function LegalLinks({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label="Legal" className="sidebar-legal flex flex-wrap gap-x-3 gap-y-1">
      {legalNav.map((item) => (
        <a
          key={item.href}
          href={item.href}
          onClick={onNavigate}
          className="rounded py-0.5 text-[11px] text-ink-2 transition-colors hover:text-ink-0"
        >
          {item.label}
        </a>
      ))}
    </nav>
  );
}

/** Off-canvas navigation for phones and small tablets. */
function MobileDrawer({
  open,
  onClose,
  path,
  status,
  onSearch,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  status: ApiStatus;
  onSearch: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!mounted || !open) return;
    restoreFocus.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      restoreFocus.current?.focus?.();
    };
  }, [mounted, open, onClose]);

  if (!mounted || !open) return null;

  return createPortal(
    <>
      <div
        className="animate-fade-in fixed inset-0 z-[var(--z-scrim)] bg-black/60 backdrop-blur-[2px] lg:hidden"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        id="mobile-nav"
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        className="animate-slide-left fixed inset-y-0 left-0 z-[var(--z-drawer)] flex w-[min(86vw,320px)] flex-col border-r border-line bg-surface-1 shadow-[24px_0_60px_-30px_rgba(0,0,0,.9)] lg:hidden"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-3">
          <Wordmark />
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="icon-btn h-9 w-9"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="px-3 pt-3">
          <button
            type="button"
            onClick={() => {
              onClose();
              onSearch();
            }}
            className="flex w-full items-center gap-2.5 rounded-[10px] border border-line bg-surface-2 px-3 py-2.5 text-left text-[13px] text-ink-2 transition hover:border-line-strong hover:text-ink-1"
          >
            <Icon name="search" size={16} />
            <span className="flex-1 truncate">Search tracks, artists, playlists</span>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <NavList path={path} onNavigate={onClose} />

          <div className="my-4 h-px bg-line" role="presentation" />

          <div className="flex items-center justify-between px-1 pb-1.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-2">
              Your playlists
            </p>
            <a
              href="/library#playlists"
              onClick={onClose}
              className="grid h-6 w-6 place-items-center rounded-full text-ink-2 transition hover:bg-surface-2 hover:text-ink-0"
              aria-label="Manage playlists"
            >
              <Icon name="plus" size={14} />
            </a>
          </div>
          <PlaylistList onNavigate={onClose} />
        </div>

        <div className="border-t border-line px-3 py-3">
          <div className="mb-2">
            <StatusRow status={status} />
          </div>
          <LegalLinks onNavigate={onClose} />
          <p className="mt-2 text-[10.5px] leading-relaxed text-ink-2">
            Audio by its creators on SoundCloud. Stream only.
          </p>
        </div>
      </div>
    </>,
    document.body,
  );
}

export default function Sidebar({ current }: Props) {
  const [path, setPath] = useState(() => normalisePath(current));
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [status, setStatus] = useState<ApiStatus>('checking');
  const hydratedRef = useRef(false);

  useEffect(() => {
    setPath(normalisePath(window.location.pathname));
    const onPageLoad = () => {
      setPath(normalisePath(window.location.pathname));
      setDrawerOpen(false);
    };
    document.addEventListener('astro:page-load', onPageLoad);
    return () => document.removeEventListener('astro:page-load', onPageLoad);
  }, [current]);

  // Read the persisted choice (the attribute is already set by the inline
  // script in <head>; this only syncs React's copy for aria/icon state).
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    const stored = document.documentElement.dataset.sidebar;
    setCollapsed(stored === 'collapsed');
  }, []);

  useEffect(() => {
    useLibrary.getState().hydrate();
    let alive = true;
    api
      .health()
      .then((health) => {
        if (alive) setStatus(health.status === 'ok' ? 'ok' : 'degraded');
      })
      .catch(() => {
        if (alive) setStatus('down');
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const closeOnDesktop = () => { if (desktop.matches) setDrawerOpen(false); };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);

  function toggleCollapsed() {
    const next = !collapsed;
    applyCollapsed(next);
    setCollapsed(next);
  }

  return (
    <>
      {/* ── Mobile top bar ─────────────────────────────────────────────── */}
      <header
        className="fixed inset-x-0 top-0 z-[var(--z-topbar)] flex h-[var(--topbar-h)] items-center gap-1 border-b border-line bg-surface-0/85 px-2 backdrop-blur-md lg:hidden"
      >
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="Open menu"
          aria-expanded={drawerOpen}
          aria-controls="mobile-nav"
          className="icon-btn h-11 w-11"
        >
          <Icon name="menu" size={22} />
        </button>
        <Wordmark />
        <div className="ml-auto flex items-center">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Search"
            className="icon-btn h-11 w-11"
          >
            <Icon name="search" size={20} />
          </button>
        </div>
      </header>

      {/* ── Desktop rail ───────────────────────────────────────────────── */}
      <aside
        aria-label="Primary"
        className="rail fixed inset-y-0 left-0 z-[var(--z-sidebar)] hidden w-[var(--sidebar-w)] flex-col border-r border-line bg-surface-1 transition-[width] duration-200 ease-[var(--ease-out-quint)] motion-reduce:transition-none lg:flex"
      >
        <div className="flex shrink-0 items-center gap-2 px-3 pb-3 pt-4">
          {collapsed ? (
            <div className="sidebar-pad flex w-full flex-col items-center gap-1.5">
              <Wordmark compact />
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label="Expand sidebar"
                aria-expanded="false"
                title="Expand sidebar"
                className="icon-btn h-8 w-8 text-ink-2"
              >
                <Icon name="panel-open" size={17} />
              </button>
            </div>
          ) : (
            <>
              <div className="min-w-0 flex-1">
                <Wordmark />
              </div>
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label="Collapse sidebar"
                aria-expanded="true"
                title="Collapse sidebar"
                className="icon-btn h-8 w-8 shrink-0 text-ink-2"
              >
                <Icon name="panel-close" size={17} />
              </button>
            </>
          )}
        </div>

        <div className="shrink-0 px-3 pb-3">
          {collapsed ? (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Search"
                title="Search (⌘K)"
                className="icon-btn h-10 w-10 border border-line bg-surface-2"
              >
                <Icon name="search" size={17} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="group flex w-full items-center gap-2.5 rounded-[10px] border border-line bg-surface-2 px-3 py-2 text-left text-[13px] text-ink-2 transition hover:border-line-strong hover:bg-surface-3 hover:text-ink-1"
            >
              <Icon name="search" size={15} />
              <span className="flex-1 truncate">Search</span>
              <kbd className="rounded border border-line bg-surface-1/60 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
                ⌘K
              </kbd>
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2">
          <NavList path={path} />

          <div className="sidebar-playlists">
            <div className="mx-1 my-3 h-px bg-line" role="presentation" />
            <div className="flex items-center justify-between px-1.5 pb-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-2">
                Your playlists
              </p>
              <a
                href="/library#playlists"
                className="grid h-6 w-6 place-items-center rounded-full text-ink-2 transition hover:bg-surface-2 hover:text-ink-0"
                aria-label="Manage playlists"
              >
                <Icon name="plus" size={14} />
              </a>
            </div>
            <PlaylistList />
          </div>
        </div>

        <div className="shrink-0 border-t border-line px-3 py-3">
          <div className="mb-2">
            <StatusRow status={status} />
          </div>
          <LegalLinks />
          <p className="sidebar-label mt-2 text-[10.5px] leading-relaxed text-ink-2">
            Audio by its creators on SoundCloud. Stream only.
          </p>
        </div>
      </aside>

      <MobileDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        path={path}
        status={status}
        onSearch={() => setPaletteOpen(true)}
      />

      <CommandSearch open={paletteOpen} onOpenChange={setPaletteOpen} />
    </>
  );
}
