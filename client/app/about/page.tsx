import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'About KYUM',
  description: 'KYUM is a fast, installable music streaming player with synced libraries, charts and audio recognition.',
  path: '/about',
  keywords: ['about KYUM', 'music web app', 'PWA music player'],
  image: staticOgImage('page', 'about', { title: 'About KYUM', artist: 'Fast, installable music player' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function AboutRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
