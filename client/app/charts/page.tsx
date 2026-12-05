import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Top Charts',
  description: 'What listeners are playing right now — live music charts updated continuously on Auralis.',
  path: '/charts',
  keywords: ['music charts', 'top songs', 'trending music', 'hit songs'],
  image: staticOgImage('page', 'charts', { title: 'Top Charts', artist: 'Trending right now on Auralis' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function ChartsRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
