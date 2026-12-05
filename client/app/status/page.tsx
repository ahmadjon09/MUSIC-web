import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Service Status',
  description: 'Live platform health, response latency and 90-day uptime history for Auralis.',
  path: '/status',
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function StatusRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
