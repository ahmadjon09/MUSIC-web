/** Structured-data builders. One shape, validated by Google's Rich Results rules. */

import type { Artist, Track } from './types';

export const SITE_NAME = 'Auralis';
export const ORG_ID = 'https://auralis.example/#organization';
export const WEBSITE_ID = 'https://auralis.example/#website';

export function organizationNode(site: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${site}/#organization`,
    name: SITE_NAME,
    url: site,
    logo: {
      '@type': 'ImageObject',
      url: `${site}/icon-512.png`,
      width: 512,
      height: 512,
    },
    description:
      'Auralis is a free, no-login web player for discovering and streaming independent music hosted on SoundCloud.',
  };
}

export function websiteNode(site: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${site}/#website`,
    name: SITE_NAME,
    url: site,
    publisher: { '@id': `${site}/#organization` },
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${site}/search?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

export function breadcrumbNode(
  site: string,
  trail: { name: string; path: string }[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: new URL(item.path, site).toString(),
    })),
  };
}

export function musicRecordingNode(site: string, track: Track, path: string): Record<string, unknown> {
  const node: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'MusicRecording',
    '@id': `${new URL(path, site).toString()}#recording`,
    name: track.title,
    url: new URL(path, site).toString(),
    byArtist: {
      '@type': 'MusicGroup',
      name: track.artist.username,
      url: new URL(`/artist/${track.artist.id}-${track.artist.permalink || 'artist'}`, site).toString(),
    },
    duration: iso(track.duration_ms),
    ...(track.artwork.large ? { image: track.artwork.large } : {}),
    ...(track.genre ? { genre: track.genre } : {}),
    ...(track.isrc ? { isrcCode: track.isrc } : {}),
    ...(track.album ? { inAlbum: { '@type': 'MusicAlbum', name: track.album } } : {}),
    ...(track.created_at ? { datePublished: track.created_at.slice(0, 10) } : {}),
    ...(track.playback_count > 0
      ? {
          interactionStatistic: [
            {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/ListenAction',
              userInteractionCount: track.playback_count,
            },
            {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/LikeAction',
              userInteractionCount: track.likes_count,
            },
          ],
        }
      : {}),
  };
  return node;
}

export function musicGroupNode(site: string, artist: Artist, path: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'MusicGroup',
    '@id': `${new URL(path, site).toString()}#artist`,
    name: artist.username,
    url: new URL(path, site).toString(),
    ...(artist.avatar_url ? { image: artist.avatar_url } : {}),
    ...(artist.bio ? { description: artist.bio.slice(0, 500) } : {}),
    ...(artist.followers_count > 0
      ? {
          interactionStatistic: {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/FollowAction',
            userInteractionCount: artist.followers_count,
          },
        }
      : {}),
    sameAs: artist.permalink_url ? [artist.permalink_url] : undefined,
  };
}

export function collectionPageNode(
  site: string,
  name: string,
  description: string,
  path: string,
  tracks: Track[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name,
    description,
    url: new URL(path, site).toString(),
    isPartOf: { '@id': `${site}/#website` },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: tracks.length,
      itemListElement: tracks.slice(0, 20).map((track, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        url: new URL(`/track/${track.id}`, site).toString(),
        name: track.title,
      })),
    },
  };
}

function iso(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s}S`;
}
