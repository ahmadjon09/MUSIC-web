import { create } from 'zustand';

export type LibrarySort = 'recent' | 'title' | 'artist';
const KEY = 'auralis.prefs.v1';

interface Prefs {
  librarySort: LibrarySort;
  sidebarOpen: boolean | null;
  setLibrarySort: (sort: LibrarySort) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: (currentResolved: boolean) => void;
}

function read(): Pick<Prefs, 'librarySort' | 'sidebarOpen'> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { librarySort?: string; sidebarOpen?: unknown };
    return {
      librarySort: saved.librarySort === 'title' || saved.librarySort === 'artist' ? saved.librarySort : 'recent',
      sidebarOpen: typeof saved.sidebarOpen === 'boolean' ? saved.sidebarOpen : null,
    };
  } catch {
    return { librarySort: 'recent', sidebarOpen: null };
  }
}

function save(librarySort: LibrarySort, sidebarOpen: boolean | null): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ librarySort, sidebarOpen }));
  } catch {
    /* private mode */
  }
}

/** Display preferences persist locally and sync when signed in. */
export const usePrefs = create<Prefs>()((set, get) => ({
  ...(typeof localStorage === 'undefined' ? { librarySort: 'recent' as LibrarySort, sidebarOpen: null } : read()),
  setLibrarySort: (librarySort) => {
    set({ librarySort });
    save(librarySort, get().sidebarOpen);
  },
  setSidebarOpen: (sidebarOpen) => {
    set({ sidebarOpen });
    save(get().librarySort, sidebarOpen);
  },
  toggleSidebar: (currentResolved) => {
    const next = !currentResolved;
    set({ sidebarOpen: next });
    save(get().librarySort, next);
  },
}));
