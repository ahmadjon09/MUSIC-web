import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../src/next/seoMeta';
import { StaticRouteShell } from '../../src/next/StaticRouteShell';

const ROUTE: StaticRouteMeta = {
  title: 'Identify a Song',
  description: 'Hold your microphone near music playing around you to recognize the track instantly on Auralis.',
  path: '/recognize',
  keywords: ['identify song', 'music recognition', 'find song playing'],
  image: staticOgImage('page', 'recognize', { title: 'Identify a Song', artist: 'Audio recognition on Auralis' }),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function RecognizeRoute() {
  return <StaticRouteShell meta={ROUTE} />;
}
