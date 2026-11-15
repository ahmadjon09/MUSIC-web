/**
 * Light, dark, or follow the device.
 *
 * The choice is stored; the palette in force is derived from it and from the device's
 * setting, and applied as one attribute on <html> (the tokens do the rest). index.html
 * runs the same rule before first paint, so a returning visitor never sees the wrong
 * palette flash: keep the two in step (tests/theme.test.ts checks they agree).
 */
import { create } from 'zustand';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'auralis.theme';
/** The browser toolbar colour: the page background of each palette. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { dark: '#12110f', light: '#faf7f2' };

export const parseChoice = (raw: string | null | undefined): ThemeChoice => (raw === 'light' || raw === 'dark' ? raw : 'system');

export const resolveTheme = (choice: ThemeChoice, prefersDark: boolean): ResolvedTheme =>
  choice === 'system' ? (prefersDark ? 'dark' : 'light') : choice;

/** One `theme-color` meta whose content follows the palette (the media-query pair in index.html only covers the device setting). */
export function applyTheme(doc: Document, resolved: ResolvedTheme, animate = false): void {
  const root = doc.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  const metas = [...doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  metas.slice(1).forEach((meta) => meta.remove());
  const meta = metas[0] ?? doc.head.appendChild(Object.assign(doc.createElement('meta'), { name: 'theme-color' }));
  meta.removeAttribute('media');
  meta.setAttribute('content', THEME_COLORS[resolved]);
  if (animate) {
    root.classList.add('theme-fade');
    setTimeout(() => root.classList.remove('theme-fade'), 320);
  }
}

const prefersDark = (): boolean => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;

function readChoice(): ThemeChoice {
  try {
    return parseChoice(localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

interface ThemeState {
  choice: ThemeChoice;
  resolved: ResolvedTheme;
  setChoice: (choice: ThemeChoice) => void;
}

export const useTheme = create<ThemeState>()((set) => ({
  choice: 'system',
  resolved: 'dark',
  setChoice: (choice) => {
    try {
      if (choice === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, choice);
    } catch {
      /* private mode: the choice holds for this visit */
    }
    const resolved = resolveTheme(choice, prefersDark());
    applyTheme(document, resolved, true);
    set({ choice, resolved });
  },
}));

/** Read the stored choice, apply it, and follow the device while the choice is "system". Returns a cleanup. */
export function initTheme(): () => void {
  const choice = readChoice();
  const resolved = resolveTheme(choice, prefersDark());
  applyTheme(document, resolved);
  useTheme.setState({ choice, resolved });
  if (typeof matchMedia === 'undefined') return () => undefined;
  const list = matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if (useTheme.getState().choice !== 'system') return;
    const next = resolveTheme('system', list.matches);
    applyTheme(document, next, true);
    useTheme.setState({ resolved: next });
  };
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}
