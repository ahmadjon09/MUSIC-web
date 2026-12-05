import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../src/next/seoMeta';
import { StaticRouteShell } from '../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Auralis — music, everywhere',
  description: 'Stream music, identify songs and keep your library in sync. Installable, fast and free of clutter.',
  path: '/',
  image: staticOgImage('site'),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function HomePage() {
  return <StaticRouteShell meta={ROUTE} />;
}
