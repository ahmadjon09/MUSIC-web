import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Copyright & DMCA',
  description: 'Copyright notice and rights-holder reporting policy for Auralis.',
  path: '/dmca',
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function DmcaRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
