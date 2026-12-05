/**
 * The route table, and the code behind each route.
 *
 * Every screen is its own chunk, loaded when first visited. `preloadRoute` fetches a
 * screen's chunk ahead of the tap (on hover, focus or touch-start) so that going there
 * feels instant; it never fetches anything twice, and never throws.
 */
import type { RouteObject } from 'react-router';
import { ROUTE_ROOTS } from './route-table';

type Loader = () => Promise<{ default: React.ComponentType }>;

const LOADERS: Record<string, Loader> = {
  '': () => import('../screens/Home'),
  search: () => import('../screens/Search'),
  recognize: () => import('../screens/Recognize'),
  library: () => import('../screens/Library'),
  charts: () => import('../screens/Charts'),
  genres: () => import('../screens/Genres'),
  genre: () => import('../screens/Genre'),
  track: () => import('../screens/Track'),
  artist: () => import('../screens/Artist'),
  playlist: () => import('../screens/Playlist'),
  profile: () => import('../screens/Profile'),
  status: () => import('../screens/Status'),
  admin: () => import('../screens/Admin'),
  'admin-setup': () => import('../screens/AdminSetup'),
  about: () => import('../screens/Legal').then((m) => ({ default: m.About })),
  privacy: () => import('../screens/Legal').then((m) => ({ default: m.Privacy })),
  terms: () => import('../screens/Legal').then((m) => ({ default: m.Terms })),
  dmca: () => import('../screens/Legal').then((m) => ({ default: m.Dmca })),
};

/** Each loader once: the first call starts the download, later calls reuse it. */
const started = new Map<string, ReturnType<Loader>>();
function load(key: string): ReturnType<Loader> {
  let promise = started.get(key);
  if (!promise) {
    promise = LOADERS[key]!();
    started.set(key, promise);
    promise.catch(() => started.delete(key)); // a failed download may be retried
  }
  return promise;
}

const lazyRoute = (key: string): Pick<RouteObject, 'lazy'> => ({
  lazy: async () => ({ Component: (await load(key)).default }),
});

export const routes = (shell: RouteObject['Component'], errorElement: RouteObject['errorElement']): RouteObject[] => [
  {
    path: '/',
    Component: shell,
    errorElement,
    children: [
      { index: true, ...lazyRoute('') },
      ...ROUTE_ROOTS.map((root): RouteObject => ({
        path: root === 'genre' || root === 'track' || root === 'artist' || root === 'playlist' ? `${root}/:id` : root,
        ...lazyRoute(root === 'genre' ? 'genre' : root),
      })),
      { path: '*', lazy: async () => ({ Component: (await import('../screens/NotFound')).default }) },
    ],
  },
];

/** Warm the chunk for the screen at `path` (a tab, a link). */
export function preloadRoute(path: string): void {
  const root = path.split(/[?#]/)[0]!.split('/')[1] ?? '';
  if (root in LOADERS) void load(root).catch(() => undefined);
}

/** After launch, fetch the screens a listener is most likely to visit next, without competing with first paint. */
export function preloadLikelyRoutes(): void {
  const run = () => ['search', 'library', 'recognize', 'track', 'profile'].forEach(preloadRoute);
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 2500);
}
