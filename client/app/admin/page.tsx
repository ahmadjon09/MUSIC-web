import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Admin',
  description: 'Auralis administration.',
  path: '/admin',
  noindex: true,
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function AdminRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
