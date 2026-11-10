/**
 * The app's icon vocabulary.
 *
 * Every glyph in the UI comes from Lucide. This file is the one place that maps
 * the short names we use in nav data, pages and components onto Lucide's own
 * names, so a page written in `.astro` and an island written in `.tsx` cannot
 * drift apart or invent their own artwork.
 *
 * It is deliberately data-only: `.astro` pages import it without pulling React
 * into the server bundle. `components/Icon.astro` renders through `astro-icon`,
 * `islands/Icon.tsx` through `lucide-react`, and both read this map.
 */

export const lucideNames = {
  home: 'house',
  search: 'search',
  charts: 'chart-column',
  trending: 'trending-up',
  library: 'library',
  list: 'list',
  disc: 'disc-3',
  music: 'music',
  user: 'user',
  'badge-check': 'badge-check',
  play: 'play',
  pause: 'pause',
  prev: 'skip-back',
  next: 'skip-forward',
  shuffle: 'shuffle',
  repeat: 'repeat',
  'repeat-one': 'repeat-1',
  heart: 'heart',
  'heart-filled': 'heart',
  queue: 'list-music',
  'queue-add': 'list-plus',
  volume: 'volume-2',
  'volume-low': 'volume-1',
  'volume-mute': 'volume-x',
  logo: 'audio-lines',
  lyrics: 'audio-lines',
  mic: 'mic-vocal',
  expand: 'maximize-2',
  collapse: 'minimize-2',
  gauge: 'gauge',
  'chevron-down': 'chevron-down',
  'chevron-right': 'chevron-right',
  'chevron-left': 'chevron-left',
  'chevron-up': 'chevron-up',
  close: 'x',
  plus: 'plus',
  more: 'ellipsis',
  share: 'share-2',
  trash: 'trash-2',
  grip: 'grip-vertical',
  clock: 'clock',
  headphones: 'headphones',
  download: 'download',
  upload: 'upload',
  external: 'external-link',
  check: 'check',
  alert: 'triangle-alert',
  info: 'info',
  spinner: 'loader-circle',
  spark: 'sparkles',
  menu: 'menu',
  'panel-close': 'panel-right-close',
  'panel-open': 'panel-right-open',
  'x-circle': 'circle-x',
  activity: 'activity',
  'refresh': 'refresh-cw',
  'shield-check': 'shield-check',
  'lock': 'lock',
  'file-text': 'file-text',
  'compass': 'compass',
  'flame': 'flame',
  'history': 'history',
  'radio': 'radio',
  'sliders': 'sliders-horizontal',
  'arrow-right': 'arrow-right',
  'circle-check': 'circle-check',
  'wifi-off': 'wifi-off',
} as const;

export type IconName = keyof typeof lucideNames;

/** Every Lucide name referenced above, for the build-time icon set include list. */
export const lucideIconList: string[] = Array.from(new Set(Object.values(lucideNames)));

/** The only glyphs painted solid rather than stroked. */
export const filledIcons: ReadonlySet<IconName> = new Set<IconName>(['heart-filled']);
