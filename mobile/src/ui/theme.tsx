import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { StyleSheet, useColorScheme, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { geometry } from '../core/layout';
import { useStore } from '../core/store';
import { translator } from './copy';

// Match client/src/styles/tokens.css, including the higher contrast accent for light mode.
const dark = {
  bg: '#12110f', panel: '#191815', tile: '#211f1b', raised: '#2a2722',
  ink: '#f5f0e6', secondary: '#c4bdae', muted: '#a39c8d', line: '#fff4e017',
  accent: '#57e4c1', on: '#071511', link: '#77f2d2', soft: '#57e4c124', danger: '#f0776b',
};
const light: typeof dark = {
  bg: '#faf7f2', panel: '#ffffff', tile: '#f3efe7', raised: '#e9e3d6',
  ink: '#1c1a16', secondary: '#4a453b', muted: '#655f52', line: '#3c2d141c',
  accent: '#087f68', on: '#fff', link: '#086b58', soft: '#087f681c', danger: '#b3261e',
};
const Theme = createContext({ c: dark, dark: true, t: translator('uz'), layout: geometry(360, 780) });
export const useUI = () => useContext(Theme);

export function UIProvider({ children }: { children: ReactNode }) {
  const { theme, language } = useStore(s => s.settings);
  const system = useColorScheme();
  const isDark = (theme === 'system' ? system : theme) !== 'light';
  const { width, height, fontScale } = useWindowDimensions();
  const { top, left, right, bottom } = useSafeAreaInsets();
  const value = useMemo(() => ({
    c: isDark ? dark : light, dark: isDark, t: translator(language),
    layout: geometry(width - left - right, height - top - bottom, fontScale),
  }), [language, isDark, width, height, left, right, top, bottom, fontScale]);
  return <Theme.Provider value={value}>{children}</Theme.Provider>;
}

export const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0, minHeight: 0 },
  row: { flexDirection: 'row', alignItems: 'center' },
  center: { alignItems: 'center', justifyContent: 'center' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  page: { flex: 1, alignSelf: 'center', width: '100%', maxWidth: 1232 },
  line: { borderWidth: 1 },
  title: { fontSize: 27, fontWeight: '800', letterSpacing: -.8 },
  heading: { fontSize: 21, fontWeight: '700', letterSpacing: -.65 },
  strong: { fontSize: 15, fontWeight: '600', letterSpacing: -.25 },
  caption: { fontSize: 13, lineHeight: 19 },
  eyebrow: { textTransform: 'uppercase', fontSize: 11, fontWeight: '800', letterSpacing: 1.55 },
  fill: { ...StyleSheet.absoluteFill },
});
