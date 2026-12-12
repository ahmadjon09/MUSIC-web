import { create } from 'zustand';

export type LibrarySort = 'recent' | 'title' | 'artist';
const KEY = 'auralis.prefs.v1';

interface Prefs {
  librarySort: LibrarySort;
  sidebarOpen: boolean | null;
  /** Show the live ping readout next to the player. */
  pingVisible: boolean;
  /** Ask for the high quality audio rung when the connection allows it. */
  highQuality: boolean;
  setLibrarySort: (sort: LibrarySort) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: (currentResolved: boolean) => void;
  setPingVisible: (visible: boolean) => void;
  setHighQuality: (high: boolean) => void;
}

type Saved = Pick<Prefs, 'librarySort' | 'sidebarOpen' | 'pingVisible' | 'highQuality'>;

export const PREF_DEFAULTS: Saved = { librarySort: 'recent', sidebarOpen: null, pingVisible: true, highQuality: true };

function read(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    return {
      librarySort: saved.librarySort === 'title' || saved.librarySort === 'artist' ? saved.librarySort : 'recent',
      sidebarOpen: typeof saved.sidebarOpen === 'boolean' ? saved.sidebarOpen : null,
      pingVisible: typeof saved.pingVisible === 'boolean' ? saved.pingVisible : PREF_DEFAULTS.pingVisible,
      highQuality: typeof saved.highQuality === 'boolean' ? saved.highQuality : PREF_DEFAULTS.highQuality,
    };
  } catch {
    return { ...PREF_DEFAULTS };
  }
}

function save(state: Saved): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode */
  }
}

const saved = (): Saved => (typeof localStorage === 'undefined' ? { ...PREF_DEFAULTS } : read());

/** Display preferences persist locally and sync when signed in. */
export const usePrefs = create<Prefs>()((set, get) => {
  const snapshot = (): Saved => ({
    librarySort: get().librarySort,
    sidebarOpen: get().sidebarOpen,
    pingVisible: get().pingVisible,
    highQuality: get().highQuality,
  });
  const commit = (change: Partial<Saved>) => {
    set(change);
    save(snapshot());
  };
  return {
    ...saved(),
    setLibrarySort: (librarySort) => commit({ librarySort }),
    setSidebarOpen: (sidebarOpen) => commit({ sidebarOpen }),
    toggleSidebar: (currentResolved) => commit({ sidebarOpen: !currentResolved }),
    setPingVisible: (pingVisible) => commit({ pingVisible }),
    setHighQuality: (highQuality) => commit({ highQuality }),
  };
});
