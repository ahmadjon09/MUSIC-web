const DEFAULT_API = 'https://ahmadjon09-fd33d.hf.space';
const BOT_UA =
  /telegrambot|whatsapp|twitterbot|facebookexternalhit|facebot|discordbot|slackbot|linkedinbot|pinterest|googlebot|bingbot|yandexbot|applebot|vkshare|skypeuripreview|embedly|redditbot|curl|wget|bot|crawler|spider|preview/i;

export interface PagesEnv {
  ASSETS: { fetch(input: Request | string): Promise<Response> };
  PUBLIC_API_BASE?: string;
}

export interface PagesContext {
  request: Request;
  env: PagesEnv;
  params: { id?: string | string[]; slug?: string | string[]; path?: string | string[] };
  next(): Promise<Response>;
}

interface SeoMetadata {
  title: string;
  artist: string;
  cover_id?: string | null;
  artist_id?: string | null;
  duration_ms?: number;
  genre?: string;
  playback_count?: number;
  track_count?: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function rawParam(param: string | string[] | undefined): string {
  const first = Array.isArray(param) ? param[0] ?? '' : param ?? '';
  return first.trim().split('-')[0] ?? '';
}

function replaceTag(html: string, pattern: RegExp, replacement: string): string {
  return pattern.test(html) ? html.replace(pattern, replacement) : html.replace('</head>', `  ${replacement}\n  </head>`);
}

export async function handleSeoPage(context: PagesContext, kind: 'track' | 'artist' | 'playlist'): Promise<Response> {
  const url = new URL(context.request.url);
  const ua = context.request.headers.get('user-agent') || '';
  if (!BOT_UA.test(ua) && !url.searchParams.has('og')) {
    return context.next();
  }

  const itemId = rawParam(context.params.id);
  if (!itemId || (kind === 'playlist' && itemId.startsWith('pl_'))) {
    return context.next();
  }

  const apiBase = (context.env.PUBLIC_API_BASE || DEFAULT_API).replace(/\/$/, '');
  const assetRes = await context.env.ASSETS.fetch(new Request(new URL('/index.html', url.origin).toString()));
  if (!assetRes.ok) {
    return context.next();
  }

  let meta: SeoMetadata | null = null;
  try {
    const res = await fetch(`${apiBase}/api/v1/seo/${kind}/${encodeURIComponent(itemId)}`, {
      signal: AbortSignal.timeout(3500),
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      meta = (await res.json()) as SeoMetadata;
    }
  } catch {
    meta = null;
  }

  if (!meta) {
    return assetRes;
  }

  const canonical = `${url.origin}/${kind}/${encodeURIComponent(itemId)}`;
  const ogImage = `${apiBase}/api/v1/og.png?kind=${kind}&id=${encodeURIComponent(itemId)}&v=3`;
  const pageTitle =
    kind === 'track'
      ? `${meta.title} — ${meta.artist} · Auralis`
      : kind === 'artist'
        ? `${meta.title} · Auralis`
        : `${meta.title} — ${meta.artist} · Auralis`;
  const description =
    kind === 'track'
      ? `Listen to ${meta.title} by ${meta.artist}${meta.genre ? ` (${meta.genre})` : ''} on Auralis.${meta.playback_count ? ` ${meta.playback_count.toLocaleString()} plays.` : ''} Stream it, read the lyrics and keep it in your library.`
      : kind === 'artist'
        ? `Listen to ${meta.title} on Auralis.${meta.track_count ? ` ${meta.track_count} tracks.` : ''} Stream the full catalogue and build your library.`
        : `Listen to playlist ${meta.title} curated by ${meta.artist} on Auralis.${meta.track_count ? ` ${meta.track_count} tracks.` : ''}`;
  const ogType = kind === 'track' ? 'music.song' : kind === 'artist' ? 'profile' : 'music.playlist';
  const keywords = [
    meta.title,
    meta.artist,
    `${meta.title} ${meta.artist}`,
    `${meta.title} lyrics`,
    `${meta.title} song`,
    meta.genre,
    'listen online',
    'music streaming',
    'Auralis',
    'free music',
  ]
    .filter(Boolean)
    .join(', ');

  const ld: Record<string, unknown> =
    kind === 'track'
      ? {
          '@context': 'https://schema.org',
          '@type': 'MusicRecording',
          name: meta.title,
          url: canonical,
          image: ogImage,
          thumbnailUrl: ogImage,
          byArtist: { '@type': 'MusicGroup', name: meta.artist },
          ...(meta.duration_ms && meta.duration_ms > 0 ? { duration: `PT${Math.round(meta.duration_ms / 1000)}S` } : {}),
          ...(meta.genre ? { genre: meta.genre } : {}),
        }
      : kind === 'artist'
        ? {
            '@context': 'https://schema.org',
            '@type': 'MusicGroup',
            name: meta.title,
            url: canonical,
            image: ogImage,
          }
        : {
            '@context': 'https://schema.org',
            '@type': 'MusicPlaylist',
            name: meta.title,
            url: canonical,
            image: ogImage,
            ...(meta.track_count ? { numTracks: meta.track_count } : {}),
          };

  let html = await assetRes.text();
  html = replaceTag(html, /<title>[^<]*<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`);
  html = replaceTag(
    html,
    /<meta\s+name="description"[^>]*>/i,
    `<meta name="description" content="${escapeHtml(description)}" />`,
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:title"[^>]*>/i,
    `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`,
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:description"[^>]*>/i,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:type"[^>]*>/i,
    `<meta property="og:type" content="${ogType}" />`,
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:image"[^>]*>/i,
    `<meta property="og:image" content="${escapeHtml(ogImage)}" />`,
  );
  html = replaceTag(
    html,
    /<meta\s+name="twitter:image"[^>]*>/i,
    `<meta name="twitter:image" content="${escapeHtml(ogImage)}" />`,
  );
  html = replaceTag(
    html,
    /<meta\s+name="keywords"[^>]*>/i,
    `<meta name="keywords" content="${escapeHtml(keywords)}" />`,
  );
  const extraHead = [
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image:secure_url" content="${escapeHtml(ogImage)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:alt" content="${escapeHtml(pageTitle)}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(pageTitle)}" />`,
    ...(kind === 'track' && meta.duration_ms ? [`<meta property="music:duration" content="${Math.round(meta.duration_ms / 1000)}" />`] : []),
    ...(kind === 'track' ? [`<meta property="music:musician" content="${escapeHtml(meta.artist)}" />`] : []),
    ...(kind === 'artist' ? [`<meta property="profile:username" content="${escapeHtml(meta.title)}" />`] : []),
    `<meta name="twitter:title" content="${escapeHtml(pageTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        ld,
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Auralis', item: `${url.origin}/` },
            { '@type': 'ListItem', position: 2, name: meta.title, item: canonical },
          ],
        },
      ],
    }).replace(/</g, '\\u003c')}</script>`,
  ].join('\n    ');
  html = html.replace('</head>', `    ${extraHead}\n  </head>`);

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

interface StaticSeo {
  title: string;
  description: string;
  keywords: string;
  path: string;
  image?: string;
  type?: string;
  noindex?: boolean;
  jsonLd?: Record<string, unknown>;
}

/**
 * Metadata for a page that has no per-item API endpoint (charts, genres, a genre or a
 * search result). The HTML shell is the same one the browser gets; only the head differs.
 */
export async function handleStaticSeoPage(context: PagesContext, meta: StaticSeo): Promise<Response> {
  const url = new URL(context.request.url);
  const ua = context.request.headers.get('user-agent') || '';
  if (!BOT_UA.test(ua) && !url.searchParams.has('og')) {
    return context.next();
  }

  const assetRes = await context.env.ASSETS.fetch(new Request(new URL('/index.html', url.origin).toString()));
  if (!assetRes.ok) return context.next();

  const canonical = `${url.origin}${meta.path}`;
  const pageTitle = meta.title.includes('Auralis') ? meta.title : `${meta.title} · Auralis`;
  const image = meta.image ?? `${url.origin}/og-default.jpg`;
  const keywords = `${meta.keywords}, Auralis, music streaming, listen online`;
  const type = meta.type ?? 'website';

  let html = await assetRes.text();
  const replace = (pattern: RegExp, replacement: string) => {
    html = pattern.test(html) ? html.replace(pattern, replacement) : html.replace('</head>', `  ${replacement}\n  </head>`);
  };
  replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`);
  replace(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${escapeHtml(meta.description)}" />`);
  replace(/<meta\s+name="keywords"[^>]*>/i, `<meta name="keywords" content="${escapeHtml(keywords)}" />`);
  replace(/<meta\s+name="robots"[^>]*>/i, `<meta name="robots" content="${meta.noindex ? 'noindex,follow' : 'index,follow,max-image-preview:large'}" />`);
  replace(/<meta\s+property="og:title"[^>]*>/i, `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`);
  replace(/<meta\s+property="og:description"[^>]*>/i, `<meta property="og:description" content="${escapeHtml(meta.description)}" />`);
  replace(/<meta\s+property="og:type"[^>]*>/i, `<meta property="og:type" content="${escapeHtml(type)}" />`);
  replace(/<meta\s+property="og:image"[^>]*>/i, `<meta property="og:image" content="${escapeHtml(image)}" />`);
  replace(/<meta\s+name="twitter:image"[^>]*>/i, `<meta name="twitter:image" content="${escapeHtml(image)}" />`);
  const extra = [
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(pageTitle)}" />`,
    `<meta name="twitter:title" content="${escapeHtml(pageTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    ...(meta.jsonLd
      ? [`<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': [meta.jsonLd] }).replace(/</g, '\\u003c')}</script>`]
      : []),
  ].join('\n    ');
  html = html.replace('</head>', `    ${extra}\n  </head>`);
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': meta.noindex ? 'public, max-age=60' : 'public, max-age=600',
    },
  });
}
