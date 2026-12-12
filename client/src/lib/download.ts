/**
 * Saving one track as an MP3.
 *
 * The server hands out a signed `/download/{id}` link on every resolve, and that link
 * is the whole download: it sets `Content-Disposition: attachment` and a readable file
 * name, so the platform's own download manager does the work, shows progress and tells
 * the listener where the file went. Nothing is held in memory here and no blob URL is
 * created — a 6 MB blob in a service worker's cache, or a revoked URL that arrives
 * before the browser has read it, is how this usually goes wrong on a phone.
 *
 * Two things the browser cannot decide for us:
 *  - which rung to save. A listener asking for the file is asking for the best copy
 *    that exists, so the request always names `high`; the server answers with the low
 *    copy and starts the high one when it does not exist yet, which is honest and
 *    still gives a playable file.
 *  - what to do while it starts. `idle` → `starting` → `saved` is all the UI needs.
 */
import { api, absoluteStreamUrl } from './api';
import { preferredQuality } from './api';
import { networkLevel } from './network';
import type { Track } from './types';

export type DownloadState = 'idle' | 'starting' | 'saved' | 'failed';

export interface DownloadRequest {
  track: Track;
  /** Ask for the better copy even on a slow link: a saved file outlives the connection. */
  quality?: 'low' | 'high';
}

const inFlight = new Map<string, Promise<boolean>>();
const listeners = new Set<(trackId: string, state: DownloadState, name?: string) => void>();
const states = new Map<string, DownloadState>();

function setState(trackId: string, state: DownloadState, name?: string): void {
  states.set(trackId, state);
  for (const listener of listeners) listener(trackId, state, name);
}

export function downloadState(trackId: string): DownloadState {
  return states.get(trackId) ?? 'idle';
}

export function subscribeDownloads(listener: (trackId: string, state: DownloadState, name?: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The file name the server will use, so the UI can promise the same one. */
export function downloadName(track: Track, quality: 'low' | 'high' = 'high'): string {
  const safe = (value: string) => value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
  const artist = safe(track.artist?.username ?? '');
  const title = safe(track.title ?? '');
  const base = artist && title ? `${artist} - ${title}` : title || artist || track.id;
  return `${base} [${quality}].mp3`;
}

/**
 * Save the track. Resolves true when the browser took the file, false when it failed —
 * the caller decides what to say about it.
 */
export async function downloadTrack({ track, quality }: DownloadRequest): Promise<boolean> {
  const existing = inFlight.get(track.id);
  if (existing) return existing;

  const run = (async () => {
    setState(track.id, 'starting');
    try {
      // `auto` asks for the best rung this connection can carry, and the ticket always
      // carries a signed download link for that rung.
      const wanted = quality ?? (networkLevel() === 'slow' ? 'low' : preferredQuality());
      const ticket = await api.resolve(track.id, wanted);
      const url = absoluteStreamUrl(ticket.download_url);
      const name = downloadName(track, ticket.quality);

      // An <a download> click is the one download path every browser treats as a real
      // file download — the same as the listener right-clicking the link. It survives
      // the page being scrolled, closed or put in the background, which a fetch and a
      // blob URL do not.
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setState(track.id, 'saved', name);
      return true;
    } catch {
      setState(track.id, 'failed');
      return false;
    } finally {
      inFlight.delete(track.id);
    }
  })();

  inFlight.set(track.id, run);
  return run;
}
