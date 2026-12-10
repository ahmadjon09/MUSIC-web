import { useEffect, useMemo } from 'react';
import type { Artist, Playlist, Track } from './types';

/**
 * Page metadata, in one place.
 *
 * Every screen renders through `usePageMetadata`, pre-rendered Next.js static
 * routes emit matching `<title>`, canonical, OpenGraph / Twitter `summary_large_image`
 * cards, and Schema.org `@graph` JSON-LD at build time, and the dedicated SEO
 * Cloudflare Worker (`seo-worker/`) generates 1200x630 PNG OG images and serves
 * crawler-ready OpenGraph HTML for every shared link.
 */

const BRAND = 'KYUM';
const DEFAULT_DESCRIPTION =
  'Stream music, identify songs and keep your library in sync. KYUM is fast, installable and free of clutter.';
const DEFAULT_KEYWORDS = [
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

export interface PageMetadata {
  /** Page title without the brand; the brand is appended unless it is already there. */
  title: string;
  description?: string;
  keywords?: string[];
  /** Absolute image address. Defaults to the site card. */
  image?: string;
  /** `website`, `music.song`, `music.playlist`, `profile`, `article`. */
  type?: string;
  /** Canonical path, e.g. `/track/p123`. Defaults to the current pathname. */
  path?: string;
  noindex?: boolean;
  /** Extra schema.org nodes, merged into the page graph. */
  jsonLd?: Record<string, unknown> | Record<string, unknown>[];
}

function siteOrigin(): string {
  return typeof location === 'undefined' ? 'https://kyum.uz' : location.origin;
}

/** Absolute address for a path on this site. */
export function absoluteUrl(path: string): string {
  return `${siteOrigin()}${path.startsWith('/') ? path : `/${path}`}`;
}

export type OgKind = 'track' | 'artist' | 'playlist' | 'genre' | 'page' | 'site';

/**
 * Auto-generated branded OpenGraph image URL (1200x630 PNG served by the SEO Worker).
 */
export function ogImageUrl(
  kind: OgKind,
  id?: string,
  extra?: { title?: string; artist?: string },
): string {
  const base = siteOrigin();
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

/**
 * Rich social-preview share link for messaging apps (Telegram, WhatsApp, X, Facebook).
 * Handled by the SEO Cloudflare Worker on kyum.uz & auralis.vebox.uz: crawlers receive
 * track-specific OG HTML + 1200x630 cover card, while humans redirect to the app route.
 */
export function shareCardUrl(kind: 'track' | 'artist' | 'playlist', id: string): string {
  const cleanId = encodeURIComponent(id);
  return `${siteOrigin()}/share/${kind}/${cleanId}`;
}

function meta(selector: string, key: string, value: string, property = false): void {
  const attr = property ? 'property' : 'name';
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${selector}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attr, key);
    document.head.appendChild(element);
  }
  if (element.content !== value) element.content = value;
}

function setJsonLd(payload: Record<string, unknown> | Record<string, unknown>[]): void {
  let script = document.head.querySelector<HTMLScriptElement>('#page-metadata');
  if (!script) {
    script = document.createElement('script');
    script.id = 'page-metadata';
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  const graph = Array.isArray(payload) ? payload : [payload];
  const serialized = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': graph,
  }).replace(/</g, '\\u003c');
  if (script.textContent !== serialized) script.textContent = serialized;
}

function unique(values: (string | null | undefined | false)[]): string[] {
  return [...new Set(values.map((value) => (typeof value === 'string' ? value.trim() : '')).filter(Boolean))];
}

/** Apply (and keep updated) every tag a page needs. Idempotent and DOM-diffed. */
export function applyMetadata(input: PageMetadata): void {
  if (typeof document === 'undefined') return;
  const title = input.title.includes(BRAND) ? input.title : `${input.title} · ${BRAND}`;
  const description = (input.description ?? DEFAULT_DESCRIPTION).slice(0, 300);
  const path = input.path ?? (typeof location === 'undefined' ? '/' : location.pathname);
  const canonical = absoluteUrl(path);
  const image = input.image ?? ogImageUrl('site');
  const type = input.type ?? 'website';
  const keywords = unique([...DEFAULT_KEYWORDS, ...(input.keywords ?? [])]).join(', ');
  const imageAlt = `${input.title} — ${BRAND}`;

  if (document.title !== title) document.title = title;
  meta('description', 'description', description);
  meta('keywords', 'keywords', keywords);
  meta(
    'robots',
    'robots',
    input.noindex
      ? 'noindex,follow'
      : 'index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1',
  );
  meta('application-name', 'application-name', BRAND);

  meta('og:site_name', 'og:site_name', BRAND, true);
  meta('og:title', 'og:title', title, true);
  meta('og:description', 'og:description', description, true);
  meta('og:type', 'og:type', type, true);
  meta('og:url', 'og:url', canonical, true);
  meta('og:image', 'og:image', image, true);
  meta('og:image:secure_url', 'og:image:secure_url', image, true);
  meta('og:image:alt', 'og:image:alt', imageAlt, true);
  meta('og:image:width', 'og:image:width', '1200', true);
  meta('og:image:height', 'og:image:height', '630', true);
  meta('og:image:type', 'og:image:type', image.endsWith('.jpg') ? 'image/jpeg' : 'image/png', true);
  meta('og:locale', 'og:locale', 'en_US', true);

  meta('twitter:card', 'twitter:card', 'summary_large_image');
  meta('twitter:title', 'twitter:title', title);
  meta('twitter:description', 'twitter:description', description);
  meta('twitter:image', 'twitter:image', image);
  meta('twitter:image:alt', 'twitter:image:alt', imageAlt);

  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.appendChild(link);
  }
  if (link.href !== canonical) link.href = canonical;

  if (input.jsonLd) setJsonLd(input.jsonLd);
}

/**
 * Apply metadata only when its actual content changes — avoids mutating `<head>` and
 * serializing JSON-LD on every React state tick or audio progress update.
 */
export function usePageMetadata(input: PageMetadata | null): void {
  const signature = useMemo(() => {
    if (!input) return '';
    return JSON.stringify([
      input.title,
      input.description ?? '',
      input.path ?? '',
      input.image ?? '',
      input.type ?? '',
      Boolean(input.noindex),
      input.keywords ?? [],
      input.jsonLd ?? null,
    ]);
  }, [input]);

  useEffect(() => {
    if (input && signature) applyMetadata(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}

function isoDuration(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds ? `${seconds}S` : ''}`;
}

/** Site-wide Organization + WebSite + SearchAction JSON-LD graph. */
export function siteJsonLdGraph(origin = siteOrigin()): Record<string, unknown>[] {
  return [
    {
      '@type': 'WebSite',
      '@id': `${origin}/#website`,
      name: BRAND,
      url: origin,
      description: DEFAULT_DESCRIPTION,
      inLanguage: ['en', 'ru', 'uz'],
      potentialAction: {
        '@type': 'SearchAction',
        target: `${origin}/search?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
    {
      '@type': 'Organization',
      '@id': `${origin}/#organization`,
      name: BRAND,
      url: origin,
      logo: `${origin}/icons/icon-512.png`,
    },
    {
      '@type': 'WebApplication',
      '@id': `${origin}/#app`,
      name: BRAND,
      url: origin,
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'All',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    },
  ];
}

export function useSiteMetadata(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    let script = document.head.querySelector<HTMLScriptElement>('#site-metadata');
    if (script) return;
    script = document.createElement('script');
    script.id = 'site-metadata';
    script.type = 'application/ld+json';
    script.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': siteJsonLdGraph(),
    }).replace(/</g, '\\u003c');
    document.head.appendChild(script);
  }, []);
}

export function useTrackMetadata(track: Track | undefined): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!track) return null;
    const artist = track.artist.username;
    const title = `${track.title} — ${artist}`;
    const path = `/track/${encodeURIComponent(track.id)}`;
    const url = absoluteUrl(path);
    const image = ogImageUrl('track', track.id, { title: track.title, artist });
    const description = track.description?.trim()
      ? `${track.title} by ${artist} — ${track.description.trim().slice(0, 200)}`
      : `Listen to ${track.title} by ${artist} online on KYUM — stream instantly with lyrics and related songs.`;
    const keywords = unique([
      track.title,
      artist,
      `${track.title} ${artist}`,
      `${track.title} lyrics`,
      `${track.title} listen online`,
      `${track.title} mp3`,
      track.genre,
      ...(track.tags ?? []).slice(0, 6),
    ]);
    return {
      title,
      description,
      keywords,
      type: 'music.song',
      path,
      image,
      jsonLd: [
        {
          '@type': 'MusicRecording',
          '@id': `${url}#recording`,
          name: track.title,
          url,
          image,
          duration: isoDuration(track.duration_ms),
          genre: track.genre || undefined,
          datePublished: track.created_at || undefined,
          byArtist: {
            '@type': 'MusicGroup',
            name: artist,
            url: absoluteUrl(`/artist/${encodeURIComponent(track.artist.id)}`),
          },
          potentialAction: {
            '@type': 'ListenAction',
            target: url,
          },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: BRAND, item: siteOrigin() },
            {
              '@type': 'ListItem',
              position: 2,
              name: artist,
              item: absoluteUrl(`/artist/${encodeURIComponent(track.artist.id)}`),
            },
            { '@type': 'ListItem', position: 3, name: track.title, item: url },
          ],
        },
      ],
    };
  }, [track]);
  useSiteMetadata();
  usePageMetadata(payload);
}

export function useArtistMetadata(artist: Artist | undefined): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!artist) return null;
    const path = `/artist/${encodeURIComponent(artist.id)}`;
    const url = absoluteUrl(path);
    const image = ogImageUrl('artist', artist.id, { title: artist.username, artist: 'Artist on KYUM' });
    const description = artist.bio?.trim()
      ? `${artist.username} on KYUM — ${artist.bio.trim().slice(0, 210)}`
      : `Stream songs, popular releases and playlists by ${artist.username} on KYUM.`;
    return {
      title: artist.username,
      description,
      keywords: [artist.username, `${artist.username} songs`, `${artist.username} music`, `${artist.username} tracks`],
      type: 'profile',
      path,
      image,
      jsonLd: [
        {
          '@type': 'MusicGroup',
          '@id': `${url}#artist`,
          name: artist.username,
          url,
          image,
          description,
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: BRAND, item: siteOrigin() },
            { '@type': 'ListItem', position: 2, name: artist.username, item: url },
          ],
        },
      ],
    };
  }, [artist]);
  useSiteMetadata();
  usePageMetadata(payload);
}

export function usePlaylistMetadata(playlist: Playlist | undefined): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!playlist) return null;
    const path = `/playlist/${encodeURIComponent(playlist.id)}`;
    const url = absoluteUrl(path);
    const curator = playlist.artist.username;
    const image = ogImageUrl('playlist', playlist.id, { title: playlist.title, artist: curator });
    const description = playlist.description?.trim()
      ? `${playlist.title} (${playlist.track_count} tracks) — ${playlist.description.trim().slice(0, 200)}`
      : `Listen to ${playlist.title} by ${curator} (${playlist.track_count} songs) on KYUM.`;
    return {
      title: `${playlist.title} — ${curator}`,
      description,
      keywords: [playlist.title, curator, `${playlist.title} playlist`],
      type: 'music.playlist',
      path,
      image,
      jsonLd: [
        {
          '@type': 'MusicPlaylist',
          '@id': `${url}#playlist`,
          name: playlist.title,
          url,
          image,
          numTracks: playlist.track_count,
          author: { '@type': 'Person', name: curator },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: BRAND, item: siteOrigin() },
            { '@type': 'ListItem', position: 2, name: playlist.title, item: url },
          ],
        },
      ],
    };
  }, [playlist]);
  useSiteMetadata();
  usePageMetadata(payload);
}

export function useChartsMetadata(): void {
  const payload = useMemo<PageMetadata>(
    () => ({
      title: 'Top Charts',
      description: 'What listeners are playing right now — live music charts updated continuously on KYUM.',
      keywords: ['music charts', 'top songs', 'trending music', 'hit songs'],
      path: '/charts',
      image: ogImageUrl('page', 'charts', { title: 'Top Charts', artist: 'Trending right now on KYUM' }),
      jsonLd: {
        '@type': 'CollectionPage',
        name: 'Top Charts · KYUM',
        url: absoluteUrl('/charts'),
      },
    }),
    [],
  );
  useSiteMetadata();
  usePageMetadata(payload);
}

export function useGenresMetadata(): void {
  const payload = useMemo<PageMetadata>(
    () => ({
      title: 'Browse Genres',
      description: 'Explore electronic, pop, hip-hop, ambient, classical, rock, jazz and regional music genres on KYUM.',
      keywords: ['music genres', 'browse genres', 'electronic', 'pop', 'hip-hop', 'lofi', 'uzbek pop'],
      path: '/genres',
      image: ogImageUrl('page', 'genres', { title: 'Genres', artist: 'Pick a sound and keep going' }),
      jsonLd: {
        '@type': 'CollectionPage',
        name: 'Genres · KYUM',
        url: absoluteUrl('/genres'),
      },
    }),
    [],
  );
  useSiteMetadata();
  usePageMetadata(payload);
}

export function useGenreMetadata(name: string, slug: string, blurb: string, topTrack?: Track): void {
  const payload = useMemo<PageMetadata>(
    () => ({
      title: `${name} Music`,
      description: blurb
        ? `${name} on KYUM — ${blurb}`
        : `Stream the best ${name} songs, artists and playlists on KYUM.`,
      keywords: [name, `${name} music`, `${name} songs`, `${name} playlist`],
      path: `/genre/${encodeURIComponent(slug)}`,
      image: topTrack
        ? ogImageUrl('track', topTrack.id, { title: `${name} · KYUM`, artist: blurb || 'Curated genre stream' })
        : ogImageUrl('genre', slug, { title: `${name} Music`, artist: blurb || 'Explore on KYUM' }),
      jsonLd: {
        '@type': 'CollectionPage',
        name: `${name} · KYUM`,
        url: absoluteUrl(`/genre/${encodeURIComponent(slug)}`),
      },
    }),
    [name, slug, blurb, topTrack],
  );
  useSiteMetadata();
  usePageMetadata(payload);
}
