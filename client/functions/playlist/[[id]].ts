import { handleSeoPage, type PagesContext } from '../_seo';

export const onRequestGet = (context: PagesContext): Promise<Response> => handleSeoPage(context, 'playlist');
