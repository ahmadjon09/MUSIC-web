// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The connection badge. It must not become load on the server it is measuring: one
 * timer, quiet when hidden, and backing off while the API is down.
 */
async function freshModule() {
  vi.resetModules();
  return import('../src/lib/ping');
}

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('__API_BASE__', 'https://api.test');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const answer = (ok = true) => Promise.resolve(new Response(null, { status: ok ? 200 : 503 }));

describe('ping watch', () => {
  it('measures the round trip and reports it', async () => {
    const ping = await freshModule();
    fetchMock.mockImplementationOnce(answer);
    const ms = await ping.pingNow();
    expect(ms).toBeTypeOf('number');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.test/api/v1/ping');
    expect(init.method).toBe('HEAD');
    expect(init.cache).toBe('no-store');
    expect(ping.pingClient.snapshot()).toMatchObject({ state: 'ok', failures: 0 });
  });

  it('keeps the worst recent sample so one lucky ping cannot hide a bad link', async () => {
    const ping = await freshModule();
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(0).mockReturnValueOnce(80).mockReturnValueOnce(100).mockReturnValueOnce(900);
    fetchMock.mockImplementation(answer);
    await ping.pingNow();
    await ping.pingNow();
    expect(ping.pingClient.snapshot().ms).toBe(800);
    expect(ping.pingClient.snapshot().worstMs).toBe(800);
  });

  it('says unreachable and counts failures when the API stops answering', async () => {
    const ping = await freshModule();
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('failed')));
    expect(await ping.pingNow()).toBeNull();
    expect(ping.pingClient.snapshot()).toMatchObject({ state: 'unreachable', failures: 1 });
  });

  it('a non-200 is a failure, not a fast answer', async () => {
    const ping = await freshModule();
    fetchMock.mockImplementationOnce(() => answer(false));
    expect(await ping.pingNow()).toBeNull();
    expect(ping.pingClient.snapshot().state).toBe('unreachable');
  });

  it('goes quiet when the browser is offline instead of hammering', async () => {
    const ping = await freshModule();
    vi.stubGlobal('navigator', { onLine: false });
    expect(await ping.pingNow()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ping.pingClient.snapshot().state).toBe('offline');
  });

  it('notifies subscribers on every change and stops when they leave', async () => {
    const ping = await freshModule();
    const listener = vi.fn();
    const off = ping.pingClient.subscribe(listener);
    fetchMock.mockImplementation(answer);
    await ping.pingNow();
    expect(listener).toHaveBeenCalled();
    const calls = listener.mock.calls.length;
    off();
    await ping.pingNow();
    expect(listener).toHaveBeenCalledTimes(calls);
  });

  it('polls on its own once watched, and stops when unwatched', async () => {
    vi.useFakeTimers();
    const ping = await freshModule();
    fetchMock.mockImplementation(answer);
    const stop = ping.startPingWatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('worries less often after three failures', async () => {
    vi.useFakeTimers();
    const ping = await freshModule();
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('down')));
    const stop = ping.startPingWatch();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(8_000);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Fourth attempt waits 30 s now.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(22_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    stop();
  });

  it('names the tone the badge paints', async () => {
    const ping = await freshModule();
    expect(ping.pingTone(null, 'idle')).toBe('idle');
    expect(ping.pingTone(null, 'offline')).toBe('danger');
    expect(ping.pingTone(120, 'ok')).toBe('ok');
    expect(ping.pingTone(900, 'ok')).toBe('warn');
  });
});
