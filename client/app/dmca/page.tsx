import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Copyright & DMCA',
  description: 'Copyright notice and rights-holder reporting policy for KYUM.',
  path: '/dmca',
  image: staticOgImage('page', 'dmca', { title: 'Copyright & DMCA', artist: 'Rights-holder reporting policy' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function DmcaRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
