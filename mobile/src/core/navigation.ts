import { create } from 'zustand';
import type { PlaylistLocal, Track } from './model';

export type Tab = 'Home' | 'Search' | 'Listen' | 'Library' | 'Profile';
export type Shelf = 'Downloads' | 'Liked songs' | 'Playlists' | 'History';
export type Screen =
  | { tab: 'Home' | 'Profile' }
  | { tab: 'Listen'; listenAt?: number }
  | { tab: 'Search'; q?: string; list?: { title: string; path: string } }
  | { tab: 'Library'; shelf?: Shelf; id?: string };
export type Form = 'Create account' | 'Sign in' | 'Edit profile' | 'Delete account' | 'Sign out';
export type Sheet =
  | { kind: 'player' | 'queue' | 'lyrics' }
  | { kind: 'song'; track: Track; playlist?: PlaylistLocal }
  | { kind: 'add' | 'remove'; track: Track }
  | { kind: 'playlist'; playlist?: PlaylistLocal; track?: Track }
  | { kind: 'account'; form: Form };

type Navigation = { pages: Screen[]; sheets: Sheet[] };
export const useNav = create<Navigation>(() => ({ pages: [{ tab: 'Home' }], sheets: [] }));
const { getState: get, setState: set } = useNav;
export function go(page: Screen) {
  const { pages } = get();
  const previous = pages.at(-1)!;
  const detail = (page.tab === 'Search' && page.list) || (page.tab === 'Library' && page.id);
  const same = previous.tab === page.tab && !detail;
  const base = same ? pages.slice(0, -1) : pages.slice(-14);
  set({ pages: page.tab === 'Home' ? [page] : [...base, page], sheets: [] });
}
export const collection = (title: string, path: string) => go({ tab: 'Search', list: { title, path } });
export const downloads = () => go({ tab: 'Library', shelf: 'Downloads' });
export const open = (sheet: Sheet) => set({ sheets: [...get().sheets, sheet] });
export const closeSheets = () => set({ sheets: [] });
export function replaceSheet(sheet: Sheet) { set({ sheets: [...get().sheets.slice(0, -1), sheet] }); }
export function back() {
  const { sheets, pages } = get();
  if (sheets.length) set({ sheets: sheets.slice(0, -1) });
  else if (pages.length > 1) set({ pages: pages.slice(0, -1) });
  else return false;
  return true;
}
