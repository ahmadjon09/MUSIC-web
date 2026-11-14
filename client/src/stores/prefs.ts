import { create } from 'zustand';

export type LibrarySort = 'recent' | 'title' | 'artist';
const KEY = 'auralis.prefs.v1';

interface Prefs {
  librarySort: LibrarySort;
  setLibrarySort: (sort: LibrarySort) => void;
}

function read(): Pick<Prefs, 'librarySort'> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { librarySort?: string };
    return { librarySort: saved.librarySort === 'title' || saved.librarySort === 'artist' ? saved.librarySort : 'recent' };
  } catch {
    return { librarySort: 'recent' };
  }
}

/** Small display preferences that are not worth an account: they live on the device. */
export const usePrefs = create<Prefs>()((set) => ({
  ...(typeof localStorage === 'undefined' ? { librarySort: 'recent' as LibrarySort } : read()),
  setLibrarySort: (librarySort) => {
    set({ librarySort });
    try {
      localStorage.setItem(KEY, JSON.stringify({ librarySort }));
    } catch {
      /* private mode */
    }
  },
}));
