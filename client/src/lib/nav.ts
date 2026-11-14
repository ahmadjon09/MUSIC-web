/**
 * One description of the app's destinations, shared by the desktop rail, the
 * mobile drawer and the mobile tab bar. Duplicating this list is how a nav
 * item ends up highlighted in one place and not the other.
 */
import type { IconName } from '../islands/Icon';

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  /** Short label used where space is tight (tab bar). */
  short?: string;
  match: (path: string) => boolean;
}

export const primaryNav: NavItem[] = [
  { href: '/', label: 'Home', icon: 'home', match: (p) => p === '/' },
  { href: '/search', label: 'Search', icon: 'search', match: (p) => p.startsWith('/search') },
  { href: '/charts', label: 'Charts', icon: 'charts', match: (p) => p.startsWith('/charts') },
  { href: '/genres', label: 'Genres', icon: 'spark', match: (p) => p.startsWith('/genre') },
  { href: '/library', label: 'Library', icon: 'library', match: (p) => p.startsWith('/library') },
  { href: '/recognize', label: 'Recognize', icon: 'mic', match: (p) => p.startsWith('/recognize') },
];

export const mobileTabs: NavItem[] = [
  { href: '/', label: 'Home', icon: 'home', match: (p) => p === '/' },
  { href: '/search', label: 'Search', icon: 'search', match: (p) => p.startsWith('/search') },
  { href: '/charts', label: 'Charts', icon: 'charts', match: (p) => p.startsWith('/charts') },
  { href: '/library', label: 'Library', icon: 'library', match: (p) => p.startsWith('/library') },
  { href: '/recognize', label: 'Recognize', short: 'Listen', icon: 'mic', match: (p) => p.startsWith('/recognize') },
];

export const legalNav = [
  { href: '/status', label: 'Server status' },
  { href: '/about', label: 'About' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
  { href: '/dmca', label: 'DMCA' },
  { href: '/design', label: 'Design' },
];

/** Normalise a pathname for matching (strips query, hash, trailing slash). */
export function normalisePath(current: string): string {
  const path = current.split('?')[0]?.split('#')[0] ?? '/';
  return path.length > 1 ? path.replace(/\/+$/, '') : path || '/';
}

/** `/track/<id>-<slug>` — one place that decides what a track URL looks like. */
export function trackPath(track: { id: string; title: string }): string {
  return `/track/${track.id}-${slugify(track.title)}`;
}

/** `/artist/<id>-<permalink>`, falling back to a placeholder permalink. */
export function artistPath(artist: { id: string; permalink?: string | null }): string {
  return `/artist/${artist.id}-${artist.permalink || 'artist'}`;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}
