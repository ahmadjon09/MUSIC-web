// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_COLORS, THEME_KEY, applyTheme, initTheme, parseChoice, resolveTheme, useTheme } from '../src/theme';

function media(dark: boolean) {
  const listeners = new Set<() => void>();
  const list = { matches: dark, addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l) };
  vi.stubGlobal('matchMedia', () => list);
  return { flip: (next: boolean) => { list.matches = next; listeners.forEach((l) => l()); }, listeners };
}

beforeEach(() => {
  document.head.innerHTML = '<meta name="theme-color" content="#12110f" media="(prefers-color-scheme: dark)"><meta name="theme-color" content="#faf7f2" media="(prefers-color-scheme: light)">';
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.className = '';
});
afterEach(() => vi.unstubAllGlobals());

describe('which palette is in force', () => {
  it.each([
    ['system', true, 'dark'],
    ['system', false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
  ] as const)('%s on a device that prefers dark=%s is %s', (choice, dark, expected) => {
    expect(resolveTheme(choice, dark)).toBe(expected);
  });

  it.each([[null, 'system'], [undefined, 'system'], ['', 'system'], ['sepia', 'system'], ['light', 'light'], ['dark', 'dark']] as const)('reads %j as %s', (raw, expected) => {
    expect(parseChoice(raw)).toBe(expected);
  });

  it('agrees with the rule index.html runs before first paint', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(html).toContain("localStorage.getItem('auralis.theme')");
    expect(html).toContain("stored === 'light' || stored === 'dark' ? stored : 'system'");
    expect(THEME_KEY).toBe('auralis.theme');
    expect(html).toContain(`theme === 'dark' ? '${THEME_COLORS.dark}' : '${THEME_COLORS.light}'`);
  });
});

describe('applying it', () => {
  it('sets the palette, the colour scheme and a single toolbar colour', () => {
    applyTheme(document, 'light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    expect(metas).toHaveLength(1);
    expect(metas[0]!.getAttribute('content')).toBe(THEME_COLORS.light);
    expect(metas[0]!.hasAttribute('media')).toBe(false);
  });

  it('cross-fades only when asked, and removes the fade afterwards', () => {
    vi.useFakeTimers();
    applyTheme(document, 'dark');
    expect(document.documentElement.classList.contains('theme-fade')).toBe(false);
    applyTheme(document, 'light', true);
    expect(document.documentElement.classList.contains('theme-fade')).toBe(true);
    vi.advanceTimersByTime(400);
    expect(document.documentElement.classList.contains('theme-fade')).toBe(false);
    vi.useRealTimers();
  });
});

describe('the listener’s choice', () => {
  it('is stored, applied at once, and "system" clears the stored value', () => {
    media(true);
    initTheme();
    useTheme.getState().setChoice('light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    useTheme.getState().setChoice('system');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(document.documentElement.dataset.theme).toBe('dark'); // the device prefers dark
  });

  it('is restored on launch', () => {
    media(true);
    localStorage.setItem(THEME_KEY, 'light');
    initTheme();
    expect(useTheme.getState()).toMatchObject({ choice: 'light', resolved: 'light' });
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('follows the device while on "system", and ignores it once a palette is chosen', () => {
    const device = media(false);
    const stop = initTheme();
    expect(document.documentElement.dataset.theme).toBe('light');
    device.flip(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    useTheme.getState().setChoice('light');
    device.flip(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    stop();
    expect(device.listeners.size).toBe(0);
  });
});
