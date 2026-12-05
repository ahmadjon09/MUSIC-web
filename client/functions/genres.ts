import { handleStaticSeoPage, type PagesContext } from './_seo';

export const onRequestGet = (context: PagesContext): Promise<Response> =>
  handleStaticSeoPage(context, {
    title: 'Genres — every sound, one tap away',
    description:
      'Browse every genre on Auralis: Uzbek pop, hip-hop, house, lo-fi, ambient, jazz and more. Pick a sound and start listening.',
    keywords: 'music genres, browse music, Uzbek music, pop music, hip hop, house music, lo-fi, ambient, jazz',
    path: '/genres',
    jsonLd: {
      '@type': 'CollectionPage',
      name: 'Genres',
      url: new URL(context.request.url).origin + '/genres',
      description: 'Every genre on Auralis.',
    },
  });
