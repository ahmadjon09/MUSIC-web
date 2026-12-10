import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Privacy Policy',
  description: 'How KYUM protects your privacy, session data and account library.',
  path: '/privacy',
  image: staticOgImage('page', 'privacy', { title: 'Privacy Policy', artist: 'Your library and privacy on KYUM' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function PrivacyRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
