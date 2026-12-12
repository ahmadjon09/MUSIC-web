import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The profile that decides cover size and audio rung. The module keeps state between
 * tests, so each test re-imports it fresh (`vi.resetModules`) — otherwise one test's
 * "slow" reading would decide the next one's level.
 */
async function freshModule() {
  vi.resetModules();
  return import('../src/lib/network');
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('network level', () => {
  it('starts optimistic and asks for the big covers and the high rung', async () => {
    const network = await freshModule();
    expect(network.networkLevel()).toBe('fast');
    expect(network.networkProfile()).toMatchObject({ artworkSize: 600, loadLazyArtwork: true, highQualityAudio: true });
  });

  it('believes navigator.connection when the browser has it', async () => {
    vi.stubGlobal('navigator', { onLine: true, connection: { effectiveType: '3g' } });
    const network = await freshModule();
    expect(network.networkLevel()).toBe('medium');
    expect(network.networkProfile()).toMatchObject({ artworkSize: 300, concurrentArtwork: 4 });
  });

  it('treats save-data as a slow link whatever the type says', async () => {
    vi.stubGlobal('navigator', { onLine: true, connection: { effectiveType: '4g', saveData: true } });
    const network = await freshModule();
    expect(network.networkLevel()).toBe('slow');
    expect(network.networkProfile()).toMatchObject({ artworkSize: 120, loadLazyArtwork: false, highQualityAudio: false });
  });

  it('drops on one slow round trip but climbs back only on two fast ones', async () => {
    const network = await freshModule();
    const seen: string[] = [];
    network.subscribeNetwork(() => seen.push(network.networkLevel()));

    network.reportNetwork({ rtt: 1600 });
    expect(network.networkLevel()).toBe('slow');

    network.reportNetwork({ rtt: 90 });
    expect(network.networkLevel()).toBe('slow');
    network.reportNetwork({ rtt: 90 });
    expect(network.networkLevel()).toBe('fast');
    expect(seen).toEqual(['slow', 'fast']);
  });

  it('a stall is enough on its own to be careful', async () => {
    const network = await freshModule();
    network.reportNetwork({ stalled: true });
    expect(network.networkLevel()).toBe('slow');
  });

  it('ignores a middling sample instead of flapping', async () => {
    const network = await freshModule();
    network.reportNetwork({ rtt: 400 });
    expect(network.networkLevel()).toBe('fast');
    network.reportNetwork({ rtt: 900 });
    expect(network.networkLevel()).toBe('medium');
  });

  it('never reports fast while the browser says 2g, however quick one call was', async () => {
    vi.stubGlobal('navigator', { onLine: true, connection: { effectiveType: '2g' } });
    const network = await freshModule();
    network.reportNetwork({ rtt: 50 });
    network.reportNetwork({ rtt: 50 });
    expect(network.networkLevel()).toBe('slow');
  });

  it('a new connection resets the measurement back to the hint', async () => {
    vi.stubGlobal('navigator', { onLine: true, connection: { effectiveType: '3g' } });
    const network = await freshModule();
    network.reportNetwork({ rtt: 2000 });
    expect(network.networkLevel()).toBe('slow');
    network.resetNetwork();
    expect(network.networkLevel()).toBe('medium');
  });
});

describe('artwork limiter', () => {
  it('runs at most as many tasks at once as the profile allows', async () => {
    const network = await freshModule();
    let running = 0;
    let peak = 0;
    const task = () =>
      network.artworkLimiter.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
      });
    await Promise.all(Array.from({ length: 20 }, task));
    expect(peak).toBeLessThanOrEqual(network.networkProfile().concurrentArtwork);
    expect(peak).toBeGreaterThan(1);
  });

  it('a slow reading lowers the limit for work already queued', async () => {
    const network = await freshModule();
    let running = 0;
    let peak = 0;
    const task = () =>
      network.artworkLimiter.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
      });
    network.reportNetwork({ stalled: true });
    await Promise.all(Array.from({ length: 12 }, task));
    expect(peak).toBeLessThanOrEqual(2);
  });
});
