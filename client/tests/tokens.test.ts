// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

/** Pull `--c-name: #rrggbb;` pairs out of one theme block. */
function theme(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/--c-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[match[1]!] = match[2]!;
  return out;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const themes = { dark: theme(":root[data-theme='dark']"), light: theme(":root[data-theme='light']") };
const SURFACES = ['bg', 's1', 's2', 's3'] as const;
const TEXT = ['ink0', 'ink1', 'ink2', 'accent-text', 'danger', 'ok', 'warn'] as const;

describe.each(Object.entries(themes))('%s theme contrast (WCAG AA)', (_name, t) => {
  it('defines every token the app uses', () => {
    for (const key of [...SURFACES, 's4', ...TEXT, 'accent', 'accent-ink', 'focus']) expect(t[key], key).toMatch(/^#/);
  });

  it.each(TEXT)('%s text is at least 4.5:1 on every surface', (fg) => {
    for (const bg of SURFACES) {
      expect(contrast(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('labels on the accent fill are at least 4.5:1', () => {
    expect(contrast(t['accent-ink']!, t.accent!)).toBeGreaterThanOrEqual(4.5);
  });

  it('the accent fill and the focus ring stand out from the page by at least 3:1', () => {
    // Non-text contrast: an icon-only play button and a keyboard focus ring must be findable.
    expect(contrast(t.accent!, t.bg!)).toBeGreaterThanOrEqual(3);
    for (const bg of SURFACES) expect(contrast(t.focus!, t[bg]!), `focus on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it('keeps the three ink levels in order of emphasis', () => {
    expect(contrast(t.ink0!, t.bg!)).toBeGreaterThan(contrast(t.ink1!, t.bg!));
    expect(contrast(t.ink1!, t.bg!)).toBeGreaterThan(contrast(t.ink2!, t.bg!));
  });
});

describe('the boot splash and theme-color agree with the palette', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  it('uses the dark and light page colours for the browser chrome', () => {
    expect(html).toContain(`content="${themes.dark.bg}" media="(prefers-color-scheme: dark)"`);
    expect(html).toContain(`content="${themes.light.bg}" media="(prefers-color-scheme: light)"`);
  });
  it('paints the same colours before React loads', () => {
    expect(html).toContain(`html { background: ${themes.dark.bg}; }`);
    expect(html).toContain(`html[data-theme='light'] { background: ${themes.light.bg}; }`);
  });
});
