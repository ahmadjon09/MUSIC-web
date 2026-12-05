import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Search Music',
  description: 'Search every song, artist and playlist instantly on Auralis.',
  path: '/search',
  keywords: ['search music', 'find songs', 'search artists', 'search playlists'],
  image: staticOgImage('page', 'search', { title: 'Search Music', artist: 'Songs, artists and playlists' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function SearchRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
