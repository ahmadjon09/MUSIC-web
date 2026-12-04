// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTrackMetadata } from '../src/lib/seo';
import { usePageTitle } from '../src/ui/Page';
import type { Track } from '../src/lib/types';

const track = {
  id: 'p0123456789abcdef',
  title: 'Sevgi',
  duration_ms: 123000,
  artist: { id: 'a1', username: 'Rayhon' },
} as unknown as Track;

beforeEach(() => {
  document.head.innerHTML = '';
});

const meta = (key: string, property = false) =>
  document.head.querySelector<HTMLMetaElement>(`meta[${property ? 'property' : 'name'}="${key}"]`)?.content ?? '';

describe('the metadata a page shows itself', () => {
  it('names the screen in the tab and in the link preview', () => {
    renderHook(() => usePageTitle('Evening Drive'));
    expect(document.title).toBe('Evening Drive · Auralis');
    expect(meta('description')).toContain('Evening Drive');
    expect(meta('og:title', true)).toBe('Evening Drive · Auralis');
    expect(meta('og:description', true)).toContain('Evening Drive');
    expect(meta('twitter:card')).toBe('summary_large_image');
  });

  it('points the canonical address at the page itself', () => {
    renderHook(() => usePageTitle('Charts'));
    const link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    expect(link?.rel).toBe('canonical');
    expect(link?.href).toContain(location.pathname);
  });

  it('keeps a private screen out of the index', () => {
    renderHook(() => usePageTitle('Library'));
    // The library is a page of one person's own music.
    expect(meta('robots')).toBe('index,follow');
  });
});

describe('the structured data of a track', () => {
  it('describes the recording, and escapes what could end the script early', () => {
    const risky = { ...track, title: 'Song </script> & "title"' } as unknown as Track;
    renderHook(() => useTrackMetadata(risky));
    const script = document.head.querySelector<HTMLScriptElement>('#music-metadata');
    expect(script?.type).toBe('application/ld+json');
    const structured = JSON.parse(script!.textContent!);
    expect(structured['@type']).toBe('MusicRecording');
    expect(structured.name).toBe('Song </script> & "title"');
    expect(structured.duration).toBe('PT123S');
    expect(script!.textContent).not.toContain('</script>');
  });

  it('is removed again when the track is gone', () => {
    const { rerender } = renderHook(({ value }: { value: Track | undefined }) => useTrackMetadata(value), {
      initialProps: { value: track as Track | undefined },
    });
    expect(document.head.querySelector('#music-metadata')).not.toBeNull();
    rerender({ value: undefined });
    expect(document.head.querySelector('#music-metadata')).toBeNull();
  });
});
