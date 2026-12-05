import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Your Library',
  description: 'Your liked tracks, playlists and listening history on Auralis.',
  path: '/library',
  noindex: true,
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function LibraryRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
