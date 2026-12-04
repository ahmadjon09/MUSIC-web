import { useEffect } from 'react';
import type { Track } from './types';

/** Update structured data during client navigation, not only on crawler requests. */
export function useTrackMetadata(track: Track | undefined): void {
  useEffect(() => {
    const existing = document.head.querySelector<HTMLScriptElement>('#music-metadata');
    if (!track) { existing?.remove(); return; }
    const script = existing ?? document.head.appendChild(document.createElement('script'));
    script.id = 'music-metadata'; script.type = 'application/ld+json';
    const apiBase = (__API_BASE__ || location.origin).replace(/\/$/, '');
    script.textContent = JSON.stringify({ '@context': 'https://schema.org', '@type': 'MusicRecording', name: track.title, byArtist: { '@type': 'MusicGroup', name: track.artist.username }, duration: `PT${Math.round(track.duration_ms / 1000)}S`, url: `${location.origin}/track/${track.id}`, image: `${apiBase}/api/v1/og.png?kind=track&id=${track.id}` }).replace(/</g, '\\u003c');
    return () => script.remove();
  }, [track]);
}
