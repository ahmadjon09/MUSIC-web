import { handleStaticSeoPage, type PagesContext } from '../_seo';

const DEFAULT_API = 'https://ahmadjon09-fd33d.hf.space';

interface GenreInfo {
  slug: string;
  name: string;
  blurb: string;
}

/**
 * A genre page for crawlers, with keywords, a share card taken from its most played
 * track, and a CollectionPage schema. Normal browsers get the app shell unchanged.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const raw = context.params.slug ?? context.params.id;
  const slug = (Array.isArray(raw) ? raw[0] : raw ?? '') || new URL(context.request.url).pathname.split('/').filter(Boolean).pop() || '';
  const safe = slug.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const apiBase = (context.env.PUBLIC_API_BASE || DEFAULT_API).replace(/\/$/, '');

  let info: GenreInfo | undefined;
  let cover: string | undefined;
  try {
    const [listRes, tracksRes] = await Promise.all([
      fetch(`${apiBase}/api/v1/genres`, { signal: AbortSignal.timeout(3000), headers: { Accept: 'application/json' } }),
      fetch(`${apiBase}/api/v1/genres/${encodeURIComponent(safe)}?limit=1`, { signal: AbortSignal.timeout(3000), headers: { Accept: 'application/json' } }),
    ]);
    if (listRes.ok) {
      const list = (await listRes.json()) as GenreInfo[];
      info = list.find((genre) => genre.slug === safe);
    }
    if (tracksRes.ok) {
      const page = (await tracksRes.json()) as { items?: { id: string }[] };
      const first = page.items?.[0];
      if (first?.id) cover = `${apiBase}/api/v1/og.png?kind=track&id=${encodeURIComponent(first.id)}&v=3`;
    }
  } catch {
    /* A slow catalogue must not make the share card fail. */
  }

  const name = info?.name || safe.replace(/-/g, ' ') || 'Music';
  const blurb = info?.blurb || '';
  return handleStaticSeoPage(context, {
    title: `${name} music — listen to the best ${name} tracks`,
    description: `Discover ${name} music on Auralis. ${blurb ? `${blurb} ` : ''}Stream ${name} songs, charts and playlists, and keep what you like in your library.`,
    keywords: `${name} music, ${name} songs, ${name} playlist, ${name} tracks, genre, listen online`,
    path: `/genre/${safe}`,
    image: cover,
    jsonLd: {
      '@type': 'CollectionPage',
      name: `${name} music`,
      url: `${new URL(context.request.url).origin}/genre/${safe}`,
      description: `The best ${name} tracks on Auralis.`,
    },
  });
}
