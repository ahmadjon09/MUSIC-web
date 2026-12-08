/** Theme, navigation chrome and toasts — the parts of the shell that move. */

import { create } from "zustand";

const THEME_KEY = "kyum.theme.v1";
const SIDEBAR_KEY = "kyum.sidebar.v1";

export type Theme = "dark" | "light";
export interface Toast {
  id: number;
  message: string;
}

interface UiState {
  theme: Theme;
  sidebarOpen: boolean;
  toasts: Toast[];

  toggleTheme: (theme?: Theme) => void;
  setSidebarOpen: (open: boolean) => void;
  toast: (message: string) => void;
  dismissToast: (id: number) => void;
}

function readTheme(): Theme {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    /* ignore */
  }
  return "dark";
}

let toastSeq = 0;

export const useUi = create<UiState>((set, get) => ({
  theme: readTheme(),
  sidebarOpen: false,
  toasts: [],

  toggleTheme(theme) {
    const next = theme ?? (get().theme === "dark" ? "light" : "dark");
    set({ theme: next });
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      /* ignore */
    }
  },

  setSidebarOpen(open) {
    set({ sidebarOpen: open });
  },

  toast(message) {
    const id = ++toastSeq;
    set({ toasts: [...get().toasts, { id, message }] });
    setTimeout(() => get().dismissToast(id), 3200);
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((toast) => toast.id !== id) });
  },
}));
