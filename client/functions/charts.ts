import { handleStaticSeoPage, type PagesContext } from './_seo';

export const onRequestGet = (context: PagesContext): Promise<Response> =>
  handleStaticSeoPage(context, {
    title: 'Charts — the most played songs right now',
    description:
      'The Auralis charts: the songs everyone is playing right now. Updated continuously, free to stream, and one tap from your library.',
    keywords: 'music charts, top songs, trending music, most played songs, hit music',
    path: '/charts',
    type: 'website',
    jsonLd: {
      '@type': 'CollectionPage',
      name: 'Charts',
      url: new URL(context.request.url).origin + '/charts',
      description: 'The most played songs on Auralis right now.',
    },
  });
