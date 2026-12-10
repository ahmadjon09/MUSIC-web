import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Service Status',
  description: 'Live platform health, response latency and 90-day uptime history for KYUM.',
  path: '/status',
  image: staticOgImage('page', 'status', { title: 'Service Status', artist: 'Live platform health & 90-day uptime' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function StatusRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
