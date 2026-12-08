"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Home,
  Library,
  ListMusic,
  Menu,
  Moon,
  Radio,
  Search,
  Sun,
  User,
  X,
} from "lucide-react";
import { useUi } from "@/stores/ui";
import { useAuth } from "@/stores/auth";
import { PlayerBar } from "@/components/player/PlayerBar";
import { Toasts } from "@/components/ui/Toasts";
import { displayName } from "@/lib/format";
import { entityOf, useRouterPath } from "@/lib/router";
import { TrackView } from "@/views/TrackView";
import { PlaylistView } from "@/views/PlaylistView";
import { ArtistView } from "@/views/ArtistView";
import { AlbumView } from "@/views/AlbumView";

const NAV = [
  { href: "/", label: "Asosiy", icon: Home },
  { href: "/search", label: "Qidiruv", icon: Search },
  { href: "/library", label: "Kutubxona", icon: Library },
  { href: "/queue", label: "Navbat", icon: ListMusic },
];

const SIDEBAR_LINKS = [
  { href: "/", label: "Asosiy sahifa" },
  { href: "/search", label: "Qidiruv" },
  { href: "/charts", label: "Reytinglar" },
  { href: "/genres", label: "Janrlar" },
  { href: "/library", label: "Kutubxona" },
  { href: "/queue", label: "Navbat" },
  { href: "/request", label: "Talab qilish" },
  { href: "/profile", label: "Profil" },
  { href: "/settings", label: "Sozlamalar" },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const nextRouter = useRouter();
  const theme = useUi((state) => state.theme);
  const toggleTheme = useUi((state) => state.toggleTheme);
  const sidebarOpen = useUi((state) => state.sidebarOpen);
  const setSidebarOpen = useUi((state) => state.setSidebarOpen);
  const user = useAuth((state) => state.user);
  const boot = useAuth((state) => state.boot);
  const customPath = useRouterPath((state) => state.path);
  const mountRouter = useRouterPath((state) => state.mount);

  useEffect(() => {
    void boot();
    mountRouter();
    void import("@/stores/library").then(({ useLibrary }) => useLibrary.getState().hydrate());
  }, [boot, mountRouter]);

  // Which view owns the content area: an entity route (no static page) wins
  // while it matches the real URL; otherwise the prerendered Next page shows.
  const entity = entityOf(
    typeof window !== "undefined" && customPath === window.location.pathname ? customPath : pathname,
  );

  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname, setSidebarOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /input|textarea|select/i.test(target.tagName)) return;
      if (event.code === "Space") {
        event.preventDefault();
        void import("@/stores/player").then(({ usePlayer }) => usePlayer.getState().toggle());
      }
      if (event.key === "/" && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        nextRouter.push("/search");
      }
      if (event.key === "ArrowLeft" && event.altKey) window.history.back();
      if (event.key === "ArrowRight" && event.altKey) window.history.forward();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nextRouter]);

  return (
    <div className="flex min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line/70 bg-elevated/60 backdrop-blur-xl lg:flex">
        <Link href="/" className="flex items-center gap-2.5 px-5 pt-6 pb-4">
          <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-accent to-accent-2 font-black text-white shadow-lg shadow-accent/30">
            K
          </span>
          <span className="text-lg font-black tracking-tight">Kyum</span>
        </Link>
        <nav className="mt-2 flex flex-col gap-0.5 px-3" aria-label="Asosiy navigatsiya">
          {SIDEBAR_LINKS.map(({ href, label }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                  active ? "bg-surface-hover text-ink" : "text-ink-2 hover:bg-surface-hover/60 hover:text-ink"
                }`}
                aria-current={active ? "page" : undefined}
              >
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto px-5 py-5 text-xs text-ink-3">
          {user ? (
            <Link href="/profile" className="block truncate font-medium text-ink-2 hover:text-ink">
              {displayName(user)}
            </Link>
          ) : (
            <Link href="/login" className="block font-medium text-ink-2 hover:text-ink">
              Kirish →
            </Link>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky top bar */}
        <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-line/60 bg-bg/70 px-3 py-2.5 backdrop-blur-xl sm:px-5">
          <button
            type="button"
            className="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-surface-hover lg:hidden"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label="Menyu"
          >
            <Menu size={18} />
          </button>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="grid size-9 place-items-center rounded-full bg-surface text-ink-2 transition hover:text-ink"
              onClick={() => window.history.back()}
              aria-label="Orqaga"
            >
              <ArrowLeft size={17} />
            </button>
            <button
              type="button"
              className="grid size-9 place-items-center rounded-full bg-surface text-ink-2 transition hover:text-ink"
              onClick={() => window.history.forward()}
              aria-label="Oldinga"
            >
              <ArrowRight size={17} />
            </button>
          </div>
          <Link
            href="/search"
            className="ml-1 hidden h-9 flex-1 items-center gap-2 rounded-full border border-line bg-surface px-4 text-sm text-ink-3 transition hover:border-ink-3/40 sm:flex sm:max-w-md"
          >
            <Search size={15} />
            <span>Qo&apos;shiq, ijrochi yoki pleylist…</span>
          </Link>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              className="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-surface-hover"
              onClick={() => toggleTheme()}
              aria-label={theme === "dark" ? "Yorug' rejim" : "Tungi rejim"}
            >
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <Link
              href={user ? "/profile" : "/login"}
              className="grid size-9 place-items-center rounded-full bg-surface text-ink-2 hover:text-ink"
              aria-label="Profil"
            >
              <User size={17} />
            </Link>
          </div>
        </header>

        {/* Mobile drawer */}
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menyu">
            <button
              type="button"
              className="absolute inset-0 bg-black/50 backdrop-blur-sm"
              onClick={() => setSidebarOpen(false)}
              aria-label="Yopish"
            />
            <div className="absolute inset-y-0 left-0 w-72 border-r border-line bg-elevated p-4 shadow-2xl page-enter">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-lg font-black tracking-tight">Kyum</span>
                <button type="button" onClick={() => setSidebarOpen(false)} aria-label="Yopish" className="grid size-9 place-items-center rounded-full hover:bg-surface-hover">
                  <X size={18} />
                </button>
              </div>
              <nav className="flex flex-col gap-1">
                {SIDEBAR_LINKS.map(({ href, label }) => (
                  <Link key={href} href={href} className="rounded-xl px-3 py-2.5 text-sm font-medium text-ink-2 hover:bg-surface-hover hover:text-ink">
                    {label}
                  </Link>
                ))}
                <Link href="/player" className="flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-medium text-ink-2 hover:bg-surface-hover">
                  <Radio size={16} /> To&apos;liq pleyer
                </Link>
              </nav>
            </div>
          </div>
        )}

        <main className="flex-1 pb-36 sm:pb-32">
          {entity
            ? entity.kind === "track" ? (
                <TrackView key={entity.id} id={entity.id} />
              ) : entity.kind === "playlist" ? (
                <PlaylistView key={entity.id} id={entity.id} />
              ) : entity.kind === "artist" ? (
                <ArtistView key={entity.id} id={entity.id} />
              ) : (
                <AlbumView key={entity.id} id={entity.id} />
              )
            : children}
        </main>

        {pathname !== "/player" && <PlayerBar />}
        <Toasts />
      </div>

      {/* Mobile bottom navigation */}
      <nav
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 flex border-t border-line/70 bg-bg/85 backdrop-blur-xl lg:hidden"
        aria-label="Pastki navigatsiya"
      >
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium transition-colors ${
                active ? "text-ink" : "text-ink-3"
              }`}
              aria-current={active ? "page" : undefined}
            >
              <Icon size={20} strokeWidth={active ? 2.4 : 1.8} />
              {label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
