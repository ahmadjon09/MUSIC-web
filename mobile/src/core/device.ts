import * as SecureStore from 'expo-secure-store';
import { Storage } from 'expo-sqlite/kv-store';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { Saved } from './library';
import { checkAudio, isFileKey, maxBytes, type SaveFile, type Source } from './offline';

export const vault = {
  read: () => SecureStore.getItemAsync('kyum.account'),
  write: (credentials: string) => SecureStore.setItemAsync('kyum.account', credentials),
  clear: () => SecureStore.deleteItemAsync('kyum.account'),
};
export const disk = {
  read: (key: string) => Storage.getItemAsync(key),
  write: (key: string, data: string) => Storage.setItemAsync(key, data),
  remove: (key: string) => Storage.removeItemAsync(key),
  keys: () => Storage.getAllKeysAsync(),
};

function folder() { return new Directory(Paths.document, 'offline'); }
function fileFor(key: string, suffix = '.mp3') {
  if (!isFileKey(key)) throw new Error('invalid_filename');
  return new File(folder(), key + suffix);
}

export async function cleanFiles(keep: Set<string>) {
  const root = folder();
  if (!root.exists) return;
  for (const file of root.list()) {
    if (file instanceof File && (file.name.endsWith('.part') || !keep.has(file.name.replace(/\.mp3$/, '')))) file.delete();
  }
}
export async function removeFile(key: string) {
  const file = fileFor(key);
  if (file.exists) file.delete();
}
export async function exists(entry: Saved) {
  return fileFor(entry.key).size === entry.bytes;
}
export async function openFile(entry: Saved): Promise<Source | null> {
  return await exists(entry) ? { uri: fileFor(entry.key).uri } : null;
}

// The native downloader streams straight to disk. Never expose a partial file to playback.
export const saveFile: SaveFile = async (url, key, signal, progress) => {
  folder().create({ intermediates: true, idempotent: true });
  const temp = fileFor(key, '.part');
  let expected = 0;
  const free = Paths.availableDiskSpace;
  const stop = new AbortController();
  const cancel = () => stop.abort();
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel);
  try {
    await File.downloadFileAsync(url, temp, {
      signal: stop.signal,
      onProgress: ({ bytesWritten, totalBytes }) => {
        if (totalBytes > 0 && !expected) expected = totalBytes;
        if (Math.max(bytesWritten, expected) > Math.min(maxBytes, free)) cancel();
        if (expected) progress(Math.min(1, bytesWritten / expected));
      },
    });
    const size = temp.size;
    const handle = temp.open(FileMode.ReadOnly);
    try { checkAudio(size, expected, await handle.readBytes(3)); }
    finally { handle.close(); }
    if (stop.signal.aborted) throw new Error('cancelled');
    await temp.move(fileFor(key));
    return size;
  } finally {
    signal.removeEventListener('abort', cancel);
    // move() changes the URI of the File instance.
    const unfinished = fileFor(key, '.part');
    if (unfinished.exists) unfinished.delete();
  }
};

export async function readClip(uri: string) {
  const file = new File(uri);
  try { return { bytes: await file.arrayBuffer(), mime: 'audio/mp4' }; }
  finally { if (file.exists) file.delete(); }
}
export function eraseClip(uri: string) {
  const file = new File(uri);
  if (file.exists) file.delete();
}
