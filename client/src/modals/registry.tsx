/**
 * Every modal the app can show: what it is called for screen readers, how it is
 * presented, and where its code lives. The code is loaded on first use (each modal is
 * its own chunk), and the common ones are warmed in the background after launch, so
 * opening one is instant without making launch heavier.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { ModalKind } from './codec';
import type { Presentation } from './ModalRoute';

export interface ModalContentProps {
  /** The arguments in the URL, already validated against the kind. */
  args: string[];
}

type Loader = () => Promise<{ default: ComponentType<ModalContentProps> }>;

const named = <M extends Record<string, ComponentType<ModalContentProps>>>(load: () => Promise<M>, key: keyof M & string): Loader => () =>
  load().then((m) => ({ default: m[key] as ComponentType<ModalContentProps> }));

interface Def {
  label: string;
  presentation: Presentation;
  size?: 'auto' | 'tall';
  dismissible?: boolean;
  load: Loader;
}

const DEFS: Record<ModalKind, Def> = {
  language: { label: 'Choose language', presentation: 'dialog', load: () => import('./content/LanguageModal') },
  consent: { label: 'Terms and privacy', presentation: 'dialog', dismissible: false, load: () => import('./content/ConsentModal') },
  player: { label: 'Now playing', presentation: 'fullscreen', load: () => import('./content/PlayerModal') },
  queue: { label: 'Play queue', presentation: 'sheet', size: 'tall', load: () => import('./content/QueueModal') },
  lyrics: { label: 'Lyrics', presentation: 'fullscreen', load: () => import('./content/LyricsModal') },
  track: { label: 'Track options', presentation: 'sheet', load: () => import('./content/TrackModal') },
  add: { label: 'Add to playlist', presentation: 'sheet', load: () => import('./content/AddModal') },
  'new-playlist': { label: 'New playlist', presentation: 'dialog', load: named(() => import('./content/PlaylistFormModals'), 'NewPlaylistModal') },
  rename: { label: 'Rename playlist', presentation: 'dialog', load: named(() => import('./content/PlaylistFormModals'), 'RenameModal') },
  confirm: { label: 'Confirm', presentation: 'dialog', load: () => import('./content/ConfirmModal') },
  auth: { label: 'Account', presentation: 'dialog', load: () => import('./content/AuthModal') },
  'edit-profile': { label: 'Edit profile', presentation: 'sheet', load: () => import('./content/EditProfileModal') },
  crop: { label: 'Position photo', presentation: 'fullscreen', load: () => import('./content/CropModal') },
  share: { label: 'Share', presentation: 'sheet', load: () => import('./content/ShareModal') },
  image: { label: 'Cover', presentation: 'fullscreen', load: () => import('./content/ImageModal') },
  search: { label: 'Search', presentation: 'overlay', load: () => import('./content/SearchModal') },
  theme: { label: 'Appearance', presentation: 'sheet', load: named(() => import('./content/SettingsModals'), 'ThemeModal') },
  speed: { label: 'Playback speed', presentation: 'sheet', load: named(() => import('./content/SettingsModals'), 'SpeedModal') },
  install: { label: 'Install the app', presentation: 'sheet', load: named(() => import('./content/SettingsModals'), 'InstallModal') },
  sort: { label: 'Sort order', presentation: 'sheet', load: named(() => import('./content/SettingsModals'), 'SortModal') },
  quality: { label: 'Audio quality', presentation: 'sheet', load: named(() => import('./content/SettingsModals'), 'QualityModal') },
};

export interface ModalDef extends Omit<Def, 'load'> {
  Content: LazyExoticComponent<ComponentType<ModalContentProps>>;
}

export const REGISTRY = Object.fromEntries(
  (Object.entries(DEFS) as [ModalKind, Def][]).map(([kind, { load, ...rest }]) => [kind, { ...rest, Content: lazy(load) }]),
) as Record<ModalKind, ModalDef>;

/** Fetch a modal's code ahead of time (hover, focus, or idle after launch). Never throws. */
export function preloadModal(kind: ModalKind): void {
  void DEFS[kind].load().catch(() => undefined);
}

/** The ones a listener is most likely to open next. */
export const COMMON_MODALS: readonly ModalKind[] = ['player', 'queue', 'track', 'add', 'search'];
