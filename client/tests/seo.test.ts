// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { applyMetadata, ogImageUrl, shareCardUrl } from '../src/lib/seo';

beforeAll(() => {
  (globalThis as unknown as { __API_BASE__: string }).__API_BASE__ = '';
});

describe('page metadata', () => {
  it('writes keywords, canonical, social cards and structured data', () => {
    applyMetadata({
      title: 'Lavanda — Gulsanam Mamazoitova',
      description: 'Listen to Lavanda on Auralis.',
      keywords: ['Lavanda', 'Gulsanam Mamazoitova', 'Lavanda lyrics'],
      type: 'music.song',
      path: '/track/p123',
      image: ogImageUrl('track', 'p123', { title: 'Lavanda', artist: 'Gulsanam Mamazoitova' }),
      jsonLd: { '@type': 'MusicRecording', name: 'Lavanda' },
    });

    expect(document.title).toBe('Lavanda — Gulsanam Mamazoitova · Auralis');
    const meta = (selector: string) => document.head.querySelector<HTMLMetaElement>(selector)?.content;
    expect(meta('meta[name="keywords"]')).toContain('Lavanda lyrics');
    expect(meta('meta[name="keywords"]')).toContain('Auralis');
    expect(meta('meta[property="og:type"]')).toBe('music.song');
    expect(meta('meta[property="og:image:width"]')).toBe('1200');
    expect(meta('meta[name="twitter:card"]')).toBe('summary_large_image');
    expect(meta('meta[name="robots"]')).toContain('index,follow');
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${location.origin}/track/p123`);

    const ld = JSON.parse(document.head.querySelector('#page-metadata')!.textContent!);
    expect(ld['@graph'][0]['@type']).toBe('MusicRecording');
  });

  it('marks private screens noindex and routes OG/share cards directly to /api/v1/og.png & /share/*', () => {
    applyMetadata({ title: 'Your library', path: '/library', noindex: true });
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex');
    expect(ogImageUrl('site')).toContain('/api/v1/og.png?kind=site');
    expect(ogImageUrl('artist', '42')).toContain('kind=artist');
    expect(ogImageUrl('playlist', '99')).toContain('kind=playlist');
    expect(shareCardUrl('track', 'p123')).toContain('/share/track/p123');
  });
});
