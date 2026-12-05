import type { Metadata } from 'next';
import { makeNextMetadata, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Privacy Policy',
  description: 'How Auralis protects your privacy, session data and account library.',
  path: '/privacy',
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function PrivacyRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
