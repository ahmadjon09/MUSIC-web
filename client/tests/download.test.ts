// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The download path: a signed link from a resolve, handed to the browser through an
 * `<a download>` click. There is no fetch of the audio here on purpose — the test asserts
 * that, because a blob URL that is revoked before the browser reads it is the classic way
 * this breaks on a phone.
 */

const resolve = vi.fn();

vi.mock('../src/lib/api', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
  return {
    ...actual,
    api: { ...actual.api, resolve: (...args: unknown[]) => resolve(...args) },
    absoluteStreamUrl: (path: string) => `https://api.test${path}`,
    preferredQuality: () => 'high',
  };
});

vi.mock('../src/lib/network', () => ({
  networkLevel: () => 'fast',
  reportNetwork: () => undefined,
  networkProfile: () => ({ artworkSize: 600, loadLazyArtwork: true, concurrentArtwork: 4, highQualityAudio: true }),
  subscribeNetwork: () => () => undefined,
  artworkLimiter: { run: <T>(task: () => Promise<T>) => task(), setLimit: () => undefined },
}));

type DownloadModule = typeof import('../src/lib/download');
let mod: DownloadModule;

beforeAll(async () => {
  mod = await import('../src/lib/download');
});

const clicks: Array<{ href: string; download: string }> = [];

beforeEach(() => {
  resolve.mockReset();
  clicks.length = 0;
  const original = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = original(tag);
    if (tag === 'a') {
      const anchor = element as HTMLAnchorElement;
      anchor.click = () => clicks.push({ href: anchor.href, download: anchor.download });
    }
    return element;
  }) as typeof document.createElement);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const track = {
  id: 'p0000000000000abc',
  title: 'Sevgi',
  artist: { username: 'Rayhon' },
} as never;

function ticket(overrides: Record<string, unknown> = {}) {
  return {
    track_id: 'p0000000000000abc',
    stream_url: '/api/v1/stream/p0000000000000abc?s=1&exp=2&sig=x&q=high',
    download_url: '/api/v1/download/p0000000000000abc?s=1&exp=2&sig=x&q=high',
    expires_at: 2,
    duration_ms: 200_000,
    format: 'mp3',
    prefetch_url: null,
    quality: 'high',
    quality_ready: true,
    ...overrides,
  };
}

describe('downloading a track', () => {
  it('follows the signed download link through the browser, not a blob', async () => {
    resolve.mockResolvedValueOnce(ticket());
    const ok = await mod.downloadTrack({ track });
    expect(ok).toBe(true);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]!.href).toBe('https://api.test/api/v1/download/p0000000000000abc?s=1&exp=2&sig=x&q=high');
    expect(clicks[0]!.download).toBe('Rayhon - Sevgi [high].mp3');
    expect(resolve).toHaveBeenCalledWith('p0000000000000abc', 'high');
  });

  it('names the file after the rung the server actually served', async () => {
    resolve.mockResolvedValueOnce(ticket({ quality: 'low' }));
    await mod.downloadTrack({ track });
    expect(clicks[0]!.download).toBe('Rayhon - Sevgi [low].mp3');
  });

  it('reports progress to whoever is watching', async () => {
    const seen: string[] = [];
    const off = mod.subscribeDownloads((_id, state) => seen.push(state));
    resolve.mockResolvedValueOnce(ticket());
    await mod.downloadTrack({ track });
    off();
    expect(seen).toEqual(['starting', 'saved']);
    expect(mod.downloadState('p0000000000000abc')).toBe('saved');
  });

  it('two taps in the same second save one file, not two', async () => {
    resolve.mockResolvedValue(ticket());
    const [first, second] = await Promise.all([mod.downloadTrack({ track }), mod.downloadTrack({ track })]);
    expect(first && second).toBe(true);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveLength(1);
  });

  it('a failed resolve says so instead of saving an empty file', async () => {
    resolve.mockRejectedValueOnce(new Error('offline'));
    const ok = await mod.downloadTrack({ track });
    expect(ok).toBe(false);
    expect(clicks).toHaveLength(0);
    expect(mod.downloadState('p0000000000000abc')).toBe('failed');
  });

  it('strips what a file system will not take from the name', () => {
    const name = mod.downloadName({ id: 'x', title: 'a/b:c*?"<>|', artist: { username: 'Os/ta' } } as never, 'low');
    expect(name).toBe('Osta - abc [low].mp3');
  });

  it('falls back to the id when there is no title at all', () => {
    expect(mod.downloadName({ id: 'p42', title: '', artist: { username: '' } } as never)).toBe('p42 [high].mp3');
  });
});
