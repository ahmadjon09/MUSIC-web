/**
 * React icon renderer.
 *
 * Lucide is the only artwork in this app. This component exists so call sites
 * read `<Icon name="play" />` (the same names the `.astro` renderer and the nav
 * data use) instead of importing a different React component for every glyph,
 * and so the accessible name and stroke weight live in one place.
 */

import type { ComponentType, SVGProps } from 'react';
import { filledIcons, lucideNames, type IconName } from '../lib/icon-names';

import {
  Activity,
  ArrowRight,
  AudioLines,
  BadgeCheck,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Compass,
  Disc3,
  Download,
  Ellipsis,
  ExternalLink,
  FileText,
  Flame,
  Gauge,
  GripVertical,
  Headphones,
  Heart,
  History,
  House,
  Info,
  Library,
  List,
  ListMusic,
  ListPlus,
  LoaderCircle,
  Lock,
  Maximize2,
  Menu,
  MicVocal,
  Minimize2,
  Music,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Repeat,
  Repeat1,
  Search,
  Share2,
  ShieldCheck,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TrendingUp,
  TriangleAlert,
  Upload,
  User,
  Volume1,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';

type Glyph = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>;

/** Alias name → Lucide component. The keys must mirror `lucideNames`. */
const glyphs: Record<string, Glyph> = {
  house: House,
  search: Search,
  'chart-column': ChartColumn,
  'trending-up': TrendingUp,
  library: Library,
  list: List,
  'disc-3': Disc3,
  music: Music,
  user: User,
  'badge-check': BadgeCheck,
  play: Play,
  pause: Pause,
  'skip-back': SkipBack,
  'skip-forward': SkipForward,
  shuffle: Shuffle,
  repeat: Repeat,
  'repeat-1': Repeat1,
  heart: Heart,
  'list-music': ListMusic,
  'list-plus': ListPlus,
  'volume-2': Volume2,
  'volume-1': Volume1,
  'volume-x': VolumeX,
  'audio-lines': AudioLines,
  'mic-vocal': MicVocal,
  'maximize-2': Maximize2,
  'minimize-2': Minimize2,
  gauge: Gauge,
  'chevron-down': ChevronDown,
  'chevron-right': ChevronRight,
  'chevron-left': ChevronLeft,
  'chevron-up': ChevronUp,
  x: X,
  plus: Plus,
  ellipsis: Ellipsis,
  'share-2': Share2,
  'trash-2': Trash2,
  'grip-vertical': GripVertical,
  clock: Clock,
  headphones: Headphones,
  download: Download,
  upload: Upload,
  'external-link': ExternalLink,
  check: Check,
  'triangle-alert': TriangleAlert,
  info: Info,
  'loader-circle': LoaderCircle,
  sparkles: Sparkles,
  menu: Menu,
  'panel-right-close': PanelRightClose,
  'panel-right-open': PanelRightOpen,
  'circle-x': CircleX,
  activity: Activity,
  'refresh-cw': RefreshCw,
  'shield-check': ShieldCheck,
  lock: Lock,
  'file-text': FileText,
  compass: Compass,
  flame: Flame,
  history: History,
  radio: Radio,
  'sliders-horizontal': SlidersHorizontal,
  'arrow-right': ArrowRight,
  'circle-check': CircleCheck,
  'wifi-off': WifiOff,
};

interface Props {
  name: IconName | (string & {});
  size?: number;
  className?: string;
  title?: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 20, className = '', title, strokeWidth = 1.8 }: Props) {
  const lucideName = (lucideNames as Record<string, string>)[name] ?? 'circle-alert';
  const Glyph = glyphs[lucideName] ?? CircleAlert;
  const filled = filledIcons.has(name as IconName);

  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      data-icon={name}
      className={`shrink-0 ${className}`}
      fill={filled ? 'currentColor' : 'none'}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    />
  );
}
