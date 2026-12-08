/**
 * The app's own path state for routes the static export cannot pre-render
 * (`/track/:id`, `/playlist/:id`, `/artist/:id`, `/album/:id`).
 *
 * Cloudflare Pages serves `/index.html` for those URLs (SPA fallback, zero
 * workers); the shell mounts, this store reads the real location, and
 * AppShell swaps in the entity view. Fixed routes keep Next's router — soft
 * navigation there, so the audio element (and the page's JS state) survives.
 */

import { create } from "zustand";

export interface EntityRoute {
  kind: "track" | "playlist" | "artist" | "album";
  id: string;
}

/** `/track/abc` → { kind: "track", id: "abc" }; anything else → null. */
export function entityOf(pathname: string): EntityRoute | null {
  const match = /^\/(track|playlist|artist|album)\/([^/?#]+)\/?$/.exec(pathname);
  if (!match) return null;
  const id = decodeURIComponent(match[2]);
  if (!id) return null;
  return { kind: match[1] as EntityRoute["kind"], id };
}

interface RouterState {
  /** The path the custom router is responsible for ("" until mounted). */
  path: string;
  mount: () => void;
  navigate: (href: string) => void;
}

export const useRouterPath = create<RouterState>((set) => ({
  path: "",
  mount() {
    if (typeof window === "undefined") return;
    const sync = () => set({ path: window.location.pathname });
    sync();
    window.addEventListener("popstate", sync);
  },
  navigate(href) {
    if (typeof window === "undefined") return;
    if (href === window.location.pathname + window.location.search) return;
    window.history.pushState({}, "", href);
    set({ path: window.location.pathname });
    // Entity views own the scroll position; going "home" should not keep it.
    if (!entityOf(href)) window.scrollTo({ top: 0 });
  },
}));

/** True for paths this router must render itself (no static HTML exists). */
export function isEntityPath(pathname: string): boolean {
  return entityOf(pathname) !== null;
}
