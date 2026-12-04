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
    const ogImage = `${apiBase}/api/v1/og.png?kind=track&id=${track.id}&v=3`;
    const payload: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'MusicRecording',
      name: track.title,
      url: `${location.origin}/track/${track.id}`,
      image: ogImage,
      thumbnailUrl: ogImage,
      byArtist: {
        '@type': 'MusicGroup',
        name: track.artist.username,
        ...(track.artist.id ? { url: `${location.origin}/artist/${track.artist.id}` } : {}),
      },
      ...(track.duration_ms > 0 ? { duration: `PT${Math.round(track.duration_ms / 1000)}S` } : {}),
      ...(track.genre ? { genre: track.genre } : {}),
      ...(track.album ? { inAlbum: { '@type': 'MusicAlbum', name: track.album } } : {}),
    };
    script.textContent = JSON.stringify(payload).replace(/</g, '\\u003c');
    return () => script.remove();
  }, [track]);
}

export function useSiteMetadata(): void {
  useEffect(() => {
    if (document.head.querySelector('#site-metadata')) return;
    const script = document.head.appendChild(document.createElement('script'));
    script.id = 'site-metadata';
    script.type = 'application/ld+json';
    script.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Auralis',
      url: location.origin,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${location.origin}/search?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    }).replace(/</g, '\\u003c');
  }, []);
}
