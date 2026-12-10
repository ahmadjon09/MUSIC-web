import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Terms of Service',
  description: 'Terms and conditions for listening and creating an account on KYUM.',
  path: '/terms',
  image: staticOgImage('page', 'terms', { title: 'Terms of Service', artist: 'Listening terms on KYUM' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function TermsRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
