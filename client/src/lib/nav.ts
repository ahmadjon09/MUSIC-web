/** One place that decides what every address in the app looks like. */

export const trackPath = (track: { id: string }): string => `/track/${track.id}`;
export const artistPath = (artist: { id: string }): string => `/artist/${artist.id}`;
export const playlistPath = (id: string): string => `/playlist/${id}`;

/** Playlists a listener makes live in the browser and are named `pl_…`; the rest come from the catalogue. */
export const isLocalPlaylist = (id: string): boolean => id.startsWith('pl_');

/**
 * Older links look like `/track/123-some-title`. The id is everything before the
 * first dash, so those keep working without a redirect table.
 */
export function idFromParam(param: string | undefined): string {
  const raw = (param ?? '').trim();
  return raw.split('-')[0] ?? raw;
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

export interface Destination {
  to: string;
  label: string;
  /** Matches the current pathname, so the right tab is lit on a nested page. */
  match: (path: string) => boolean;
}

/** The root destinations: bottom tabs on phones, the rail or sidebar elsewhere. */
export const TABS: readonly (Destination & { icon: 'home' | 'search' | 'mic' | 'library' | 'user' })[] = [
  { to: '/', label: 'Home', icon: 'home', match: (p) => p === '/' },
  { to: '/search', label: 'Search', icon: 'search', match: (p) => p.startsWith('/search') || p.startsWith('/genre') || p === '/charts' },
  { to: '/recognize', label: 'Listen', icon: 'mic', match: (p) => p.startsWith('/recognize') },
  { to: '/library', label: 'Library', icon: 'library', match: (p) => p.startsWith('/library') || p.startsWith('/playlist') },
  { to: '/profile', label: 'Profile', icon: 'user', match: (p) => p.startsWith('/profile') },
];

export const LEGAL_LINKS: readonly { to: string; label: string }[] = [
  { to: '/about', label: 'About' },
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/dmca', label: 'DMCA' },
  { to: '/status', label: 'Status' },
];
