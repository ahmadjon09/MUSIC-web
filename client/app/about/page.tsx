import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'About Auralis',
  description: 'Auralis is a fast, installable music streaming player with synced libraries, charts and audio recognition.',
  path: '/about',
  keywords: ['about Auralis', 'music web app', 'PWA music player'],
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function AboutRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
