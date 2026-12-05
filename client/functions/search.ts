import { handleStaticSeoPage, type PagesContext } from './_seo';

export const onRequestGet = (context: PagesContext): Promise<Response> =>
  handleStaticSeoPage(context, {
    title: 'Search every song, artist and playlist',
    description: 'Search Auralis for songs, artists and playlists. Find a track by name, an artist or a mix in one tap.',
    keywords: 'search music, find songs, search artists, search playlists',
    path: '/search',
    noindex: true,
  });
