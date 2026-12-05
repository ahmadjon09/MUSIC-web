import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Admin Setup',
  description: 'Auralis initial administrator setup.',
  path: '/admin-setup',
  noindex: true,
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function AdminSetupRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
