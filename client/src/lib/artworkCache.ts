/** Reuse the actual decoded size when a cover moves from a list into the player. */
const loaded = new Map<string, string>();
export const cachedArtwork = (id: string): string | undefined => loaded.get(id);
export function rememberArtwork(id: string, url: string): void {
  if (!url || url.startsWith('data:')) return;
  loaded.delete(id);
  loaded.set(id, url);
  if (loaded.size > 600) loaded.delete(loaded.keys().next().value!);
}
