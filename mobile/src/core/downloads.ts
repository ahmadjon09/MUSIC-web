import { randomUUID } from 'expo-crypto';
import { create } from 'zustand';
import { api } from './api';
import { removeFile, saveFile } from './device';
import type { Track } from './model';
import { notify, quality, updateDownloads, useStore } from './store';

export const useTransfers = create<Record<string, number>>(() => ({}));
const pending = new Map<string, AbortController>();
let queue = Promise.resolve();

export function cancel(id: string) { pending.get(id)?.abort(); }
useStore.subscribe((state, prev) => {
  if (state.changing && !prev.changing) {
    pending.forEach(job => job.abort());
    pending.clear();
    useTransfers.setState({}, true);
  }
});

export function download(track: Track) {
  const { id } = track;
  const { online, changing, downloads } = useStore.getState();
  if (changing || pending.has(id) || downloads[id]) return;
  if (!online) return notify('Connect to the internet to download music.');
  const task = new AbortController();
  const signal = task.signal;
  const key = randomUUID();
  pending.set(id, task);
  useTransfers.setState({ [id]: 0 });
  // Ask for the ticket when the transfer starts, not when the user adds it to the queue.
  queue = queue.then(async () => {
    let published = false;
    const timer = setTimeout(() => task.abort(), 300_000);
    try {
      if (signal.aborted) return;
      const url = await api.media(id, 'download', quality(), signal);
      const bytes = await saveFile(url, key, signal, fraction => {
        const percent = Math.floor(fraction * 100);
        if (!signal.aborted && percent !== useTransfers.getState()[id]) useTransfers.setState({ [id]: percent });
      });
      if (signal.aborted) return;
      await updateDownloads(previous => ({ ...previous, [id]: { track, key, bytes, at: Date.now() } }));
      published = true;
      if (!signal.aborted) notify('Saved for offline listening.');
    } catch {
      if (!signal.aborted) notify('Download failed. Check your connection and free space.');
    } finally {
      clearTimeout(timer);
      if (!published) await removeFile(key).catch(() => undefined);
      if (pending.get(id) === task) {
        pending.delete(id);
        const next = { ...useTransfers.getState() };
        delete next[id];
        useTransfers.setState(next, true);
      }
    }
  });
}

export async function discard(id: string) {
  const entry = useStore.getState().downloads[id];
  if (!entry) return;
  try {
    await updateDownloads(previous => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    await removeFile(entry.key);
  } catch { notify('Could not save changes on this device.'); }
}
