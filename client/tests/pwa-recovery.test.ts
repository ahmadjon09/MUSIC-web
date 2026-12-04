// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverFromStaleChunks } from '../src/lib/staleChunks';

/**
 * Cloudflare answers a request for a file that no longer exists with the app shell (that is
 * how the single-page fallback works), so a tab opened before a deploy that asks for an old
 * script receives HTML and the module load fails. The app reloads once to get the new build.
 * What must never happen is a reload loop on a deploy that is actually broken.
 */
describe('a tab left open across a deploy', () => {
  const reload = vi.fn();
  let fail: (event?: Partial<Event>) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-14T12:00:00Z'));
    sessionStorage.clear();
    reload.mockReset();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
    // Capture the listener instead of adding a new one to the shared window on every test.
    const add = vi.spyOn(window, 'addEventListener');
    recoverFromStaleChunks();
    const registered = add.mock.calls.find(([type]) => type === 'vite:preloadError');
    expect(registered, 'the recovery must listen for failed module loads').toBeTruthy();
    const handler = registered?.[1] as (event: Event) => void;
    fail = (event = {}) => handler({ preventDefault: vi.fn(), ...event } as unknown as Event);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reloads once when a script that no longer exists fails to load', () => {
    fail();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stops the failure from surfacing as an error', () => {
    const preventDefault = vi.fn();
    fail({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
  });

  it('does not loop: a second failure right after the reload is left alone', () => {
    fail();
    vi.advanceTimersByTime(2_000);
    fail();
    fail();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is only suppressed for 30 seconds, so a later deploy can recover again', () => {
    fail();
    vi.advanceTimersByTime(29_000);
    fail();
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    fail();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('remembers across the reload itself (the guard lives in sessionStorage)', () => {
    fail();
    expect(Number(sessionStorage.getItem('auralis.reload'))).toBe(Date.now());
  });
});
