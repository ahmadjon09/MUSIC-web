// Browser harness for the demo server. Credentials never go into web storage.
import type { Saved } from './library';
import { checkAudio, type SaveFile, type Source } from './offline';

let login: string | null = null;
export const vault = {
  read: async () => login,
  write: async (value: string) => { login = value; },
  clear: async () => { login = null; },
};
export const disk = {
  read: async (key: string) => localStorage.getItem(key),
  write: async (key: string, value: string) => localStorage.setItem(key, value),
  remove: async (key: string) => localStorage.removeItem(key),
  keys: async () => Object.keys(localStorage),
};
const cache = () => caches.open('kyum-demo-audio');
const path = (key: string) => `/offline/${key}`;
export async function cleanFiles(keep: Set<string>) {
  const store = await cache();
  for (const request of await store.keys()) if (!keep.has(request.url.split('/').pop()!)) await store.delete(request);
}
export async function removeFile(key: string) { await (await cache()).delete(path(key)); }
export async function exists(entry: Saved) { return !!await (await cache()).match(path(entry.key)); }
export async function openFile(entry: Saved): Promise<Source | null> {
  const response = await (await cache()).match(path(entry.key));
  if (!response) return null;
  const uri = URL.createObjectURL(await response.blob());
  return { uri, release: () => URL.revokeObjectURL(uri) };
}
export const saveFile: SaveFile = async (url, key, signal, progress) => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('download_failed');
  const file = await response.blob();
  checkAudio(file.size, Number(response.headers.get('content-length')), new Uint8Array(await file.slice(0, 3).arrayBuffer()));
  await (await cache()).put(path(key), new Response(file));
  progress(1);
  return file.size;
};
export async function readClip(uri: string) {
  try { return { bytes: await (await fetch(uri)).arrayBuffer(), mime: 'audio/webm' }; }
  finally { URL.revokeObjectURL(uri); }
}
export function eraseClip(uri: string) { URL.revokeObjectURL(uri); }
