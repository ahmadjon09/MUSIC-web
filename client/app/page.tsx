import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../src/next/seoMeta';
import { PauseNotice } from '../src/app/PauseNotice';

const ROUTE: StaticRouteMeta = {
  title: 'KYUM — back soon as an app',
  description:
    'We have paused the KYUM website for now while we rethink everything. We will be back soon — this time as a mobile app.',
  path: '/',
  image: staticOgImage('site'),
};

export const metadata: Metadata = makeNextMetadata(ROUTE);

export default function HomePage() {
  return <PauseNotice />;
}
