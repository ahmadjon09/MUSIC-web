import {
  ALLOWED_SITES,
  BRAND,
  CORE_KEYWORDS,
  DEFAULT_SITE,
  GENRES,
  GENRE_MAP,
  PAGE_METADATA,
} from './keywords.js';
import { bytesToDataUri, renderOgPng } from './og.js';

const DEFAULT_API_ORIGIN = 'https://ahmadjon09-jdsa8d.hf.space';
const CRAWLER_UA =
  /bot|crawl|spider|slurp|telegram|whatsapp|twitter|facebookexternalhit|facebot|discord|slack|linkedin|pinterest|applebot|yandex|bingpreview|vkshare|skypeuripreview|embedly|redditbot|quora|outbrain|duckduckbot/i;

export function isCrawler(userAgent) {
  return Boolean(userAgent && CRAWLER_UA.test(userAgent));
}

export function resolveSiteOrigin(requestUrl) {
  try {
    const url = new URL(requestUrl);
    const origin = url.origin.toLowerCase();
    if (ALLOWED_SITES.has(origin)) return origin;
  } catch {
    // Ignore malformed URLs.
  }
  return DEFAULT_SITE;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function formatDurationMs(durationMs) {
  if (!durationMs || durationMs <= 0) return '';
  const total = Math.floor(durationMs / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function formatCount(value) {
  if (!value || value <= 0) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function dedupeKeywords(extra = []) {
  return [...new Set([...CORE_KEYWORDS, ...extra].map((k) => String(k || '').trim()).filter(Boolean))].join(', ');
}

function apiBase(env) {
  const raw = env?.API_ORIGIN?.trim() || DEFAULT_API_ORIGIN;
  return raw.replace(/\/$/, '');
}

async function fetchJsonWithTimeout(url, fetcher, timeoutMs = 2500) {
  try {
    const res = await fetcher(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchArtDataUri(base, kind, id, fetcher, timeoutMs = 2200) {
  if (!id) return '';
  const route = kind === 'artist' ? `/api/v1/art/artist/${encodeURIComponent(id)}?size=lg` : `/api/v1/art/track/${encodeURIComponent(id)}?size=lg`;
  try {
    const res = await fetcher(`${base}${route}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return '';
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.startsWith('image/') || ct.includes('svg')) return '';
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!buf.byteLength || buf.byteLength > 2_500_000) return '';
    return bytesToDataUri(buf, ct.split(';')[0] || 'image/jpeg');
  } catch {
    return '';
  }
}

export function fallbackSitemapXml(siteOrigin) {
  const base = siteOrigin.replace(/\/$/, '');
  const today = new Date().toISOString().slice(0, 10);
  const staticPages = [
    ['/', 'daily', '1.0'],
    ['/charts', 'hourly', '0.9'],
    ['/genres', 'weekly', '0.8'],
    ['/search', 'daily', '0.8'],
    ['/recognize', 'weekly', '0.7'],
    ['/about', 'monthly', '0.5'],
    ['/status', 'daily', '0.4'],
    ['/privacy', 'monthly', '0.3'],
    ['/terms', 'monthly', '0.3'],
    ['/dmca', 'monthly', '0.3'],
  ];
  const rows = staticPages.map(
    ([path, freq, prio]) =>
      `  <url><loc>${escapeXml(`${base}${path}`)}</loc><lastmod>${today}</lastmod><changefreq>${freq}</changefreq><priority>${prio}</priority></url>`,
  );
  for (const genre of GENRES) {
    rows.push(
      `  <url><loc>${escapeXml(`${base}/genre/${genre.slug}`)}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>0.8</priority><image:image><image:loc>${escapeXml(`${base}/og/genre/${genre.slug}.png`)}</image:loc><image:title>${escapeXml(`${genre.name} · ${BRAND}`)}</image:title></image:image></url>`,
    );
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    ...rows,
    '</urlset>',
  ].join('\n');
}

export function robotsTxt(siteOrigin) {
  const base = siteOrigin.replace(/\/$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /charts',
    'Allow: /genres',
    'Allow: /genre/',
    'Allow: /search',
    'Allow: /recognize',
    'Allow: /track/',
    'Allow: /artist/',
    'Allow: /playlist/',
    'Allow: /about',
    'Allow: /status',
    'Allow: /privacy',
    'Allow: /terms',
    'Allow: /dmca',
    'Allow: /og/',
    'Allow: /share/',
    'Disallow: /admin',
    'Disallow: /admin-setup',
    'Disallow: /library',
    'Disallow: /profile',
    '',
    'User-agent: TelegramBot',
    'Allow: /',
    '',
    'User-agent: Twitterbot',
    'Allow: /',
    '',
    'User-agent: facebookexternalhit',
    'Allow: /',
    '',
    'User-agent: WhatsApp',
    'Allow: /',
    '',
    'User-agent: Discordbot',
    'Allow: /',
    '',
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

function parseOgRoute(pathname, searchParams) {
  if (pathname === '/og.png') {
    return {
      kind: searchParams.get('kind') || 'site',
      id: searchParams.get('id') || '',
      title: searchParams.get('title') || '',
      artist: searchParams.get('artist') || '',
    };
  }
  if (pathname === '/og/site.png') {
    return { kind: 'site', id: '', title: searchParams.get('title') || '', artist: searchParams.get('artist') || '' };
  }
  const match = pathname.match(/^\/og\/(track|artist|playlist|genre|page)\/([^/]+?)\.png$/);
  if (match) {
    return {
      kind: match[1],
      id: decodeURIComponent(match[2]),
      title: searchParams.get('title') || '',
      artist: searchParams.get('artist') || '',
    };
  }
  return null;
}

function parseEntityRoute(pathname) {
  const shareMatch = pathname.match(/^\/share\/(track|artist|playlist)\/([^/]+)\/?$/);
  if (shareMatch) return { isShare: true, kind: shareMatch[1], id: decodeURIComponent(shareMatch[2]) };

  const entityMatch = pathname.match(/^\/(track|artist|playlist)\/([^/]+)\/?$/);
  if (entityMatch) return { isShare: false, kind: entityMatch[1], id: decodeURIComponent(entityMatch[2]) };

  const genreMatch = pathname.match(/^\/genre\/([^/]+)\/?$/);
  if (genreMatch) return { isShare: false, kind: 'genre', id: decodeURIComponent(genreMatch[1]) };

  return null;
}

async function resolveOgCardSpec(route, api, fetcher) {
  const { kind, id, title: qTitle, artist: qArtist } = route;
  if (kind === 'site') {
    return {
      title: qTitle || 'Music, everywhere',
      artist: qArtist || 'Stream songs, live charts & song recognition',
      badge: 'FREE ONLINE MUSIC PLAYER',
      subtitle: 'Search, discover and listen across every device',
      coverDataUri: '',
    };
  }
  if (kind === 'page') {
    const pageMeta = PAGE_METADATA[id.toLowerCase()] || PAGE_METADATA.home;
    return {
      title: qTitle || pageMeta.cardTitle,
      artist: qArtist || pageMeta.cardArtist,
      badge: pageMeta.badge,
      subtitle: 'KYUM online music player',
      coverDataUri: '',
    };
  }
  if (kind === 'genre') {
    const info = GENRE_MAP.get(id.toLowerCase());
    const remote = await fetchJsonWithTimeout(`${api}/api/v1/seo/genre/${encodeURIComponent(id)}`, fetcher, 1800);
    const coverDataUri = remote?.cover_id ? await fetchArtDataUri(api, 'track', remote.cover_id, fetcher, 1800) : '';
    const label = info?.name || id.replaceAll('-', ' ');
    return {
      title: qTitle || `${label} Music`,
      artist: qArtist || info?.blurb || 'Curated genre stream on KYUM',
      badge: `GENRE · ${label.toUpperCase()}`,
      subtitle: 'Songs, artists and curated playlists',
      coverDataUri,
    };
  }

  const remote = id ? await fetchJsonWithTimeout(`${api}/api/v1/seo/${kind}/${encodeURIComponent(id)}`, fetcher, 2500) : null;
  if (remote) {
    const coverTarget = remote.cover_id || (kind === 'artist' ? remote.artist_id || id : '');
    const coverDataUri = coverTarget
      ? await fetchArtDataUri(api, kind === 'artist' ? 'artist' : 'track', coverTarget, fetcher, 2200)
      : '';
    const badgeParts = [kind.toUpperCase()];
    if (remote.duration_ms) badgeParts.push(formatDurationMs(Number(remote.duration_ms)));
    if (remote.genre) badgeParts.push(String(remote.genre));
    if (kind === 'playlist' && remote.track_count) badgeParts.push(`${remote.track_count} TRACKS`);
    const subParts = [];
    if (remote.playback_count) subParts.push(`${formatCount(Number(remote.playback_count))} plays`);
    if (kind === 'artist' && remote.track_count) subParts.push(`${remote.track_count} tracks`);
    return {
      title: qTitle || remote.title || 'Listen on KYUM',
      artist: qArtist || remote.artist || 'KYUM',
      badge: badgeParts.filter(Boolean).join(' · '),
      subtitle: subParts.join(' · ') || 'Listen free on KYUM',
      coverDataUri,
    };
  }

  return {
    title: qTitle || (kind === 'artist' ? 'Artist on KYUM' : kind === 'playlist' ? 'Playlist on KYUM' : 'Track on KYUM'),
    artist: qArtist || 'KYUM',
    badge: kind.toUpperCase(),
    subtitle: 'Stream free online on KYUM',
    coverDataUri: '',
  };
}

function renderSeoHtml({
  siteOrigin,
  path,
  title,
  description,
  keywords,
  ogType = 'website',
  ogImage,
  jsonLd,
  headline,
  subline,
  extraLinks = [],
}) {
  const canonical = `${siteOrigin}${path}`;
  const fullTitle = title.includes(BRAND) ? title : `${title} · ${BRAND}`;
  const ldSerialized = JSON.stringify({ '@context': 'https://schema.org', '@graph': jsonLd }).replaceAll('<', '\\u003c');
  const linksHtml = extraLinks
    .map(([href, label]) => `<li><a href="${escapeHtml(`${siteOrigin}${href}`)}">${escapeHtml(label)}</a></li>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(description.slice(0, 300))}" />
  <meta name="keywords" content="${escapeHtml(keywords)}" />
  <meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1" />
  <meta name="application-name" content="${BRAND}" />
  <link rel="canonical" href="${escapeHtml(canonical)}" />
  <link rel="sitemap" type="application/xml" title="Sitemap" href="${escapeHtml(`${siteOrigin}/sitemap.xml`)}" />
  <meta property="og:site_name" content="${BRAND}" />
  <meta property="og:type" content="${escapeHtml(ogType)}" />
  <meta property="og:title" content="${escapeHtml(fullTitle)}" />
  <meta property="og:description" content="${escapeHtml(description.slice(0, 300))}" />
  <meta property="og:url" content="${escapeHtml(canonical)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <meta property="og:image:secure_url" content="${escapeHtml(ogImage)}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${escapeHtml(fullTitle)}" />
  <meta property="og:locale" content="en_US" />
  <meta property="og:locale:alternate" content="uz_UZ" />
  <meta property="og:locale:alternate" content="ru_RU" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(fullTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(description.slice(0, 300))}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />
  <meta name="twitter:image:alt" content="${escapeHtml(fullTitle)}" />
  <script type="application/ld+json">${ldSerialized}</script>
</head>
<body>
  <main>
    <h1>${escapeHtml(headline || fullTitle)}</h1>
    <p>${escapeHtml(subline || description)}</p>
    <p><a href="${escapeHtml(canonical)}">Open on ${BRAND}</a></p>
    ${linksHtml ? `<ul>${linksHtml}</ul>` : ''}
  </main>
</body>
</html>`;
}

function siteGraph(siteOrigin) {
  return [
    {
      '@type': 'WebSite',
      '@id': `${siteOrigin}/#website`,
      name: BRAND,
      url: siteOrigin,
      inLanguage: ['en', 'ru', 'uz'],
      potentialAction: {
        '@type': 'SearchAction',
        target: `${siteOrigin}/search?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
    {
      '@type': 'Organization',
      '@id': `${siteOrigin}/#organization`,
      name: BRAND,
      url: siteOrigin,
      logo: `${siteOrigin}/icons/icon-512.png`,
    },
  ];
}

export async function handleSeoRequest(request, env, ctx, { wasmModule, fontBuffers, fetcher = fetch, cache = null } = {}) {
  const url = new URL(request.url);
  const siteOrigin = resolveSiteOrigin(request.url);
  const siteLabel = new URL(siteOrigin).hostname.toUpperCase();
  const api = apiBase(env);

  // 1. robots.txt
  if (url.pathname === '/robots.txt') {
    return new Response(robotsTxt(siteOrigin), {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  // 2. Auto-growing dynamic sitemap.xml (and paginated /sitemap-tracks-N.xml)
  if (url.pathname === '/sitemap.xml' || /^\/sitemap-[a-z0-9-]+\.xml$/.test(url.pathname)) {
    const pageMatch = url.pathname.match(/^\/sitemap-tracks-(\d+)\.xml$/);
    const pageParam = pageMatch ? `&page=${pageMatch[1]}` : '';
    try {
      const upstream = await fetcher(`${api}/api/v1/sitemap.xml?site=${encodeURIComponent(siteOrigin)}${pageParam}`, {
        headers: { Accept: 'application/xml, text/xml' },
        signal: AbortSignal.timeout(4500),
      });
      if (upstream.ok) {
        const xml = await upstream.text();
        if (xml.includes('<urlset') || xml.includes('<sitemapindex')) {
          const normalized = xml.replaceAll('https://auralis.vebox.uz', siteOrigin).replaceAll('https://kyum.uz', siteOrigin);
          return new Response(normalized, {
            status: 200,
            headers: {
              'Content-Type': 'application/xml; charset=utf-8',
              'Cache-Control': 'public, max-age=600, s-maxage=600',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
      }
    } catch {
      // Fallback below keeps search crawlers healthy even if the origin Space is waking.
    }
    return new Response(fallbackSitemapXml(siteOrigin), {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // 3. Dynamic OG image generation (/og/site.png, /og/page/:slug.png, /og/track/:id.png, /og/genre/:slug.png, /og.png)
  const ogRoute = parseOgRoute(url.pathname, url.searchParams);
  if (ogRoute) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    if (cache) {
      const cached = await cache.match(request);
      if (cached) return cached;
    }
    const spec = await resolveOgCardSpec(ogRoute, api, fetcher);
    const png = await renderOgPng({ ...spec, siteLabel }, { wasmModule, fontBuffers });
    const response = new Response(request.method === 'HEAD' ? null : png, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=86400, s-maxage=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
    if (cache && request.method === 'GET' && ctx?.waitUntil) {
      ctx.waitUntil(cache.put(request, response.clone()));
    }
    return response;
  }

  // 4. Entity & share routes (/share/:kind/:id, /track/:id, /artist/:id, /playlist/:id, /genre/:slug)
  const entity = parseEntityRoute(url.pathname);
  const bot = isCrawler(request.headers.get('user-agent') || '');

  if (entity?.isShare && !bot) {
    return Response.redirect(`${siteOrigin}/${entity.kind}/${encodeURIComponent(entity.id)}`, 302);
  }

  // Human browsers never go through SEO HTML rendering — pass directly to the static SPA.
  if (!bot) {
    return fetcher(request);
  }

  if (entity && (entity.kind === 'track' || entity.kind === 'artist' || entity.kind === 'playlist')) {
    const remote = await fetchJsonWithTimeout(`${api}/api/v1/seo/${entity.kind}/${encodeURIComponent(entity.id)}`, fetcher, 2500);
    const title = remote?.title || `${entity.kind} on ${BRAND}`;
    const artist = remote?.artist || BRAND;
    const ogImage = `${siteOrigin}/og/${entity.kind}/${encodeURIComponent(entity.id)}.png`;
    const canonicalPath = `/${entity.kind}/${encodeURIComponent(entity.id)}`;
    const pageTitle = entity.kind === 'artist' ? `${title} · ${BRAND}` : `${title} — ${artist} · ${BRAND}`;
    const description =
      remote?.description?.trim() ||
      (entity.kind === 'artist'
        ? `Stream songs, albums and top releases by ${title} on ${BRAND}.`
        : `Listen to ${title} by ${artist} online on ${BRAND} — free streaming with lyrics and charts.`);
    const keywords = dedupeKeywords([title, artist, `${title} ${artist}`, `${title} mp3`, `${title} listen online`, remote?.genre]);
    const ogType = entity.kind === 'track' ? 'music.song' : entity.kind === 'playlist' ? 'music.playlist' : 'profile';
    const node =
      entity.kind === 'track'
        ? {
            '@type': 'MusicRecording',
            name: title,
            url: `${siteOrigin}${canonicalPath}`,
            image: ogImage,
            byArtist: { '@type': 'MusicGroup', name: artist },
            potentialAction: { '@type': 'ListenAction', target: `${siteOrigin}${canonicalPath}` },
          }
        : entity.kind === 'playlist'
          ? { '@type': 'MusicPlaylist', name: title, url: `${siteOrigin}${canonicalPath}`, image: ogImage }
          : { '@type': 'MusicGroup', name: title, url: `${siteOrigin}${canonicalPath}`, image: ogImage };

    const html = renderSeoHtml({
      siteOrigin,
      path: canonicalPath,
      title: pageTitle,
      description,
      keywords,
      ogType,
      ogImage,
      jsonLd: [...siteGraph(siteOrigin), node],
      headline: entity.kind === 'artist' ? title : `${title} — ${artist}`,
      subline: description,
    });
    return new Response(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300, s-maxage=600' },
    });
  }

  if (entity?.kind === 'genre') {
    const info = GENRE_MAP.get(entity.id.toLowerCase());
    const label = info?.name || entity.id.replaceAll('-', ' ');
    const ogImage = `${siteOrigin}/og/genre/${encodeURIComponent(entity.id)}.png`;
    const description = `Stream the best ${label} songs, artists and curated mixes online on ${BRAND}. ${info?.blurb || ''}`.trim();
    const html = renderSeoHtml({
      siteOrigin,
      path: `/genre/${encodeURIComponent(entity.id)}`,
      title: `${label} Music · ${BRAND}`,
      description,
      keywords: dedupeKeywords([label, `${label} music`, `${label} songs`, `${label} playlist`]),
      ogImage,
      jsonLd: [
        ...siteGraph(siteOrigin),
        { '@type': 'CollectionPage', name: `${label} · ${BRAND}`, url: `${siteOrigin}/genre/${encodeURIComponent(entity.id)}` },
      ],
      headline: `${label} Music`,
      subline: description,
    });
    return new Response(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=600, s-maxage=1800' },
    });
  }

  // 5. Crawler requests for static pages (/, /charts, /genres, /search, /recognize, /about, /status, /privacy, /terms, /dmca)
  const slug = url.pathname === '/' ? 'home' : url.pathname.replace(/^\/|\/$/g, '');
  const pageMeta = PAGE_METADATA[slug];
  if (pageMeta) {
    const ogImage = slug === 'home' ? `${siteOrigin}/og/site.png` : `${siteOrigin}/og/page/${slug}.png`;
    const html = renderSeoHtml({
      siteOrigin,
      path: pageMeta.path,
      title: pageMeta.title,
      description: pageMeta.description,
      keywords: dedupeKeywords(pageMeta.keywords),
      ogImage,
      jsonLd: [
        ...siteGraph(siteOrigin),
        { '@type': 'WebPage', name: pageMeta.title, description: pageMeta.description, url: `${siteOrigin}${pageMeta.path}` },
      ],
      headline: pageMeta.cardTitle,
      subline: pageMeta.description,
      extraLinks: [
        ['/charts', 'Top Charts'],
        ['/genres', 'Browse Genres'],
        ['/search', 'Search Music'],
        ['/recognize', 'Identify a Song'],
        ...GENRES.slice(0, 6).map((g) => [`/genre/${g.slug}`, g.name]),
      ],
    });
    return new Response(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=600, s-maxage=1800' },
    });
  }

  return fetcher(request);
}
