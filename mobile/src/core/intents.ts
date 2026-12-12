// Entry points that ask the app to start listening: the Quick Settings tile, the
// long-press launcher shortcut and any automation app that can open a URL.
export const LISTEN_URL = 'kyum://listen';

export function isListenUrl(url: string | null | undefined): boolean {
  return !!url && /^kyum:\/\/listen\/?(?:\?[^#]*)?$/.test(url);
}
