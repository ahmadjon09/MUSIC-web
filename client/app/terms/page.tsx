import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Terms of Service',
  description: 'Terms and conditions for listening and creating an account on Auralis.',
  path: '/terms',
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function TermsRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
