import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Profile',
  description: 'Manage your Auralis account, language, theme and synced library.',
  path: '/profile',
  noindex: true,
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function ProfileRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
