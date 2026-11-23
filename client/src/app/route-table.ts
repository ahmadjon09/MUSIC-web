/**
 * The top-level URL segments the single-page app answers.
 *
 * Pure data with no imports, on purpose: the router reads it at runtime and the
 * build reads it to emit `_redirects`, so a hosting layer that does not understand
 * `not_found_handling` still serves index.html for a deep link or a refresh on any
 * of these routes. Add a route here and both follow.
 */
export const ROUTE_ROOTS = [
  'search',
  'library',
  'recognize',
  'charts',
  'genres',
  'genre',
  'track',
  'artist',
  'playlist',
  'profile',
  'status',
  'admin',
  'admin-setup',
  'about',
  'privacy',
  'terms',
  'dmca',
] as const;

export type RouteRoot = (typeof ROUTE_ROOTS)[number];
