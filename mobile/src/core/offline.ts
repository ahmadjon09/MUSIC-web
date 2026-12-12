import { isTrack, type Track } from './model';
import type { Downloads, Saved } from './library';

export const isFileKey = (key: string) => /^[a-f0-9-]{36}$/.test(key);
export const maxBytes = 250 * 1024 * 1024;

export function checkAudio(bytes: number, expected: number, header: Uint8Array) {
  const id3 = header[0] === 73 && header[1] === 68 && header[2] === 51;
  const frame = header[0] === 255 && (header[1] & 224) === 224;
  if ((!id3 && !frame) || bytes < 1024 || bytes > maxBytes || (expected > 0 && bytes !== expected)) {
    throw new Error('invalid_audio');
  }
}

export async function reconcileFiles(index: Downloads, exists: (entry: Saved) => Promise<boolean>) {
  const result: Downloads = {};
  for (const [id, entry] of Object.entries(index)) {
    if (isTrack(entry?.track) && entry.track.id === id && isFileKey(entry.key) && entry.bytes > 0 && await exists(entry)) {
      result[id] = entry;
    }
  }
  return result;
}

export type Source = { uri: string; release?: () => void };
export type Progress = (fraction: number) => void;
export type SaveFile = (url: string, key: string, signal: AbortSignal, progress: Progress) => Promise<number>;

export async function playbackSource(
  track: Track, downloads: Downloads, online: boolean,
  local: (entry: Saved) => Promise<Source | null>, remote: () => Promise<string>,
): Promise<Source> {
  const entry = downloads[track.id];
  if (entry) {
    const source = await local(entry);
    if (source) return source;
  }
  if (!online) throw new Error('not_downloaded');
  return { uri: await remote() };
}
