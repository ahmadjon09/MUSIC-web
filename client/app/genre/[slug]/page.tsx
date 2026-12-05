import type { Metadata } from 'next';
import { makeNextMetadata, staticOgImage, type StaticRouteMeta } from '../../../src/next/seoMeta';
import { StaticRouteShell } from '../../../src/next/StaticRouteShell';

const GENRE_LABELS: Record<string, string> = {
  uzbek: 'Uzbek Music',
  pop: 'Pop',
  lofi: 'Lo-Fi',
  house: 'House',
  techno: 'Techno',
  hiphop: 'Hip-Hop',
  electronic: 'Electronic',
  ambient: 'Ambient',
  chill: 'Chill',
  jazz: 'Jazz',
  synthwave: 'Synthwave',
  rock: 'Rock',
  rnb: 'R&B',
  'drum-and-bass': 'Drum & Bass',
};

export function generateStaticParams() {
  return Object.keys(GENRE_LABELS).map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const label = GENRE_LABELS[slug] ?? slug.replace(/-/g, ' ');
  return makeNextMetadata({
    title: `${label} Songs & Playlists`,
    description: `Stream the best ${label} songs, artists and curated mixes online on Auralis.`,
    path: `/genre/${slug}`,
    keywords: [label, `${label} music`, `${label} songs`],
    image: staticOgImage('genre', slug, { title: label, artist: 'Curated genre stream on Auralis' }),
  });
}

export default async function GenreSlugRoute({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const label = GENRE_LABELS[slug] ?? slug.replace(/-/g, ' ');
  const meta: StaticRouteMeta = {
    title: `${label} Songs & Playlists`,
    description: `Stream the best ${label} songs, artists and curated mixes online on Auralis.`,
    path: `/genre/${slug}`,
    keywords: [label, `${label} music`, `${label} songs`],
    image: staticOgImage('genre', slug, { title: label, artist: 'Curated genre stream on Auralis' }),
  };
  return <StaticRouteShell meta={meta} />;
}
