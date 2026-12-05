import type { Metadata } from 'next';

const BRAND = 'Auralis';
const DEFAULT_SITE = 'https://auralis.vebox.uz';

export function buildSiteOrigin(): string {
  const raw = process.env.PUBLIC_SITE_URL?.trim();
  if (!raw) return DEFAULT_SITE;
  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_SITE;
  }
}

export function buildApiOrigin(): string {
  const raw = process.env.PUBLIC_API_BASE?.trim();
  if (!raw) return '';
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

export function staticOgImage(
  kind: 'site' | 'page' | 'genre',
  id?: string,
  extra?: { title?: string; artist?: string },
): string {
  const base = buildApiOrigin() || buildSiteOrigin();
  const params = new URLSearchParams();
  params.set('kind', id || kind === 'site' ? kind : 'site');
  if (id && kind !== 'site') params.set('id', id);
  if (extra?.title) params.set('title', extra.title);
  if (extra?.artist) params.set('artist', extra.artist);
  params.set('v', '4');
  return `${base}/api/v1/og.png?${params.toString()}`;
}

export interface StaticRouteMeta {
  title: string;
  description: string;
  path: string;
  keywords?: string[];
  noindex?: boolean;
  image?: string;
}

export function makeNextMetadata(route: StaticRouteMeta): Metadata {
  const site = buildSiteOrigin();
  const fullTitle = route.title.includes(BRAND) ? route.title : `${route.title} · ${BRAND}`;
  const canonical = `${site}${route.path}`;
  const image = route.image ?? staticOgImage('site');
  const keywords = [
    'Auralis',
    'music streaming',
    'listen online',
    'free music',
    'songs',
    'artists',
    'playlists',
    'charts',
    'Uzbek music',
    ...(route.keywords ?? []),
  ];

  return {
    metadataBase: new URL(site),
    title: fullTitle,
    description: route.description,
    applicationName: BRAND,
    keywords,
    alternates: {
      canonical,
    },
    robots: route.noindex
      ? { index: false, follow: true }
      : {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            'max-image-preview': 'large',
            'max-snippet': -1,
            'max-video-preview': -1,
          },
        },
    openGraph: {
      type: 'website',
      siteName: BRAND,
      title: fullTitle,
      description: route.description,
      url: canonical,
      locale: 'en_US',
      images: [
        {
          url: image,
          secureUrl: image,
          width: 1200,
          height: 630,
          alt: fullTitle,
          type: 'image/png',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: fullTitle,
      description: route.description,
      images: [image],
    },
  };
}

export function buildStaticJsonLd(route: StaticRouteMeta): Record<string, unknown> {
  const site = buildSiteOrigin();
  const canonical = `${site}${route.path}`;
  const fullTitle = route.title.includes(BRAND) ? route.title : `${route.title} · ${BRAND}`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${site}/#website`,
        name: BRAND,
        url: site,
        description:
          'Stream music, identify songs and keep your library in sync. Auralis is fast, installable and free of clutter.',
        inLanguage: ['en', 'ru', 'uz'],
        potentialAction: {
          '@type': 'SearchAction',
          target: `${site}/search?q={search_term_string}`,
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'Organization',
        '@id': `${site}/#organization`,
        name: BRAND,
        url: site,
        logo: `${site}/icons/icon-512.png`,
      },
      {
        '@type': 'WebApplication',
        '@id': `${site}/#app`,
        name: BRAND,
        url: site,
        applicationCategory: 'MultimediaApplication',
        operatingSystem: 'All',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      },
      {
        '@type': 'WebPage',
        '@id': `${canonical}#webpage`,
        name: fullTitle,
        description: route.description,
        url: canonical,
        isPartOf: { '@id': `${site}/#website` },
      },
    ],
  };
}
