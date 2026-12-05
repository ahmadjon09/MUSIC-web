import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Browse Genres',
  description: 'Explore electronic, pop, hip-hop, ambient, classical, rock, jazz and regional music genres on Auralis.',
  path: '/genres',
  keywords: ['music genres', 'browse genres', 'electronic', 'pop', 'hip-hop', 'lofi', 'uzbek pop'],
  image: staticOgImage('page', 'genres', { title: 'Genres', artist: 'Pick a sound and keep going' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function GenresRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
