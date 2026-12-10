import type { Metadata } from 'next';

const BRAND = 'KYUM';
const DEFAULT_SITE = 'https://kyum.uz';

export const SEO_KEYWORDS = [
  'KYUM',
  'kyum.uz',
  'music streaming',
  'listen to music online',
  'free music player',
  'MP3 online',
  'top music charts',
  'song recognition',
  'curated playlists',
  'Uzbek music',
  "o'zbek qo'shiqlar",
  'yangi taronalar 2026',
  'musiqalar onlayn tinglash',
  'xit qo‘shiqlar',
  'bepul musiqa',
  'слушать музыку онлайн бесплатно',
  'новинки музыки 2026',
  'чарты музыки',
];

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
  const base = buildSiteOrigin();
  const effectiveKind = id || kind === 'site' ? kind : 'site';
  const path =
    effectiveKind === 'site'
      ? '/og/site.png'
      : `/og/${effectiveKind}/${encodeURIComponent(id!)}.png`;
  const params = new URLSearchParams();
  if (extra?.title) params.set('title', extra.title.slice(0, 120));
  if (extra?.artist) params.set('artist', extra.artist.slice(0, 90));
  const qs = params.toString();
  return qs ? `${base}${path}?${qs}` : `${base}${path}`;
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
  const keywords = [...new Set([...SEO_KEYWORDS, ...(route.keywords ?? [])])];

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
      alternateLocale: ['uz_UZ', 'ru_RU'],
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
          'Stream music, identify songs and keep your library in sync. KYUM is fast, installable and free of clutter.',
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
