import {
  House, Search, ChartNoAxesColumn, TrendingUp, Library, List, Disc3, Music2,
  User, BadgeCheck, Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1,
  Heart, ListMusic, ListPlus, Volume2, Volume1, VolumeX, Captions, Mic, Maximize,
  Minimize, Gauge, ChevronDown, ChevronRight, ChevronLeft, ChevronUp, X, Plus,
  Ellipsis, Share2, Trash2, GripVertical, Clock, Headphones, Download, Upload,
  ExternalLink, Check, TriangleAlert, Info, LoaderCircle, Sparkles, Menu,
  PanelLeftClose, PanelLeftOpen, CircleX, RefreshCw, AudioLines,
} from 'lucide-react';

const icons = {
  home: House, search: Search, charts: ChartNoAxesColumn, trending: TrendingUp,
  library: Library, list: List, disc: Disc3, music: Music2, user: User,
  'badge-check': BadgeCheck, play: Play, pause: Pause, prev: SkipBack, next: SkipForward,
  shuffle: Shuffle, repeat: Repeat, 'repeat-one': Repeat1, heart: Heart,
  'heart-filled': Heart, queue: ListMusic, 'queue-add': ListPlus, volume: Volume2,
  'volume-low': Volume1, 'volume-mute': VolumeX, lyrics: Captions, mic: Mic,
  expand: Maximize, collapse: Minimize, gauge: Gauge, 'chevron-down': ChevronDown,
  'chevron-right': ChevronRight, 'chevron-left': ChevronLeft, 'chevron-up': ChevronUp,
  close: X, plus: Plus, more: Ellipsis, share: Share2, trash: Trash2, grip: GripVertical,
  clock: Clock, headphones: Headphones, download: Download, upload: Upload,
  external: ExternalLink, check: Check, alert: TriangleAlert, info: Info,
  spinner: LoaderCircle, spark: Sparkles, menu: Menu, 'panel-close': PanelLeftClose,
  'panel-open': PanelLeftOpen, 'x-circle': CircleX, refresh: RefreshCw, waveform: AudioLines,
};
export type IconName = keyof typeof icons;
interface Props {
  name: IconName | (string & {});
  size?: number;
  className?: string;
  title?: string;
  strokeWidth?: number;
}
export function Icon({ name, size = 20, className = '', title, strokeWidth = 1.8 }: Props) {
  const Glyph = icons[name as IconName] ?? Music2;
  return <Glyph size={size} strokeWidth={strokeWidth}
    className={`auralis-icon shrink-0 ${className}`}
    fill={name === 'heart-filled' ? 'currentColor' : 'none'}
    role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} />;
}
