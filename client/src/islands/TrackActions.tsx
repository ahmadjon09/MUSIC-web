/**
 * The only interactive bit of a track card: play, and a small "more" menu.
 * Kept tiny on purpose — one island per card, hydrated when visible.
 */

import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { api } from '../lib/api';
import type { Track } from '../lib/types';
import { Icon } from './Icon';

interface Props {
  track: Track;
  contextIds: string[];
  contextLabel: string;
  contextHref?: string;
  variant?: 'fab' | 'row';
  contextKey: string;
}

/**
 * The queue needs full track objects, but a shelf only knows ids. They are
 * fetched lazily, in one request, the first time a card in that shelf is played.
 */
const resolvedContexts = new Map<string, Promise<Track[]>>();

async function resolveContext(ids: string[]): Promise<Track[]> {
  return Promise.all(
    ids.map(async (id) => {
      const known = useLibrary.getState().tracks[id];
      if (known) return known;
      try {
        const payload = await api.track(id);
        return payload.track;
      } catch {
        return null;
      }
    }),
  ).then((tracks) => tracks.filter((track): track is Track => Boolean(track)));
}

export default function TrackActions({ track, contextIds, contextLabel, contextHref, variant = 'fab', contextKey }: Props) {
  const playTrack = usePlayer((state) => state.playTrack);
  const playQueue = usePlayer((state) => state.playQueue);
  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const toggle = usePlayer((state) => state.toggle);
  const addToQueue = usePlayer((state) => state.addToQueue);

  const liked = useLibrary((state) => Boolean(state.liked[track.id]));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [justLiked, setJustLiked] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    useLibrary.getState().hydrate();
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  async function handlePlay(event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!track.playable) return;
    if (isCurrent) {
      toggle();
      return;
    }
    setPending(true);
    try {
      let promise = resolvedContexts.get(contextKey);
      if (!promise) {
        promise = resolveContext(contextIds);
        resolvedContexts.set(contextKey, promise);
      }
      const tracks = await promise;
      if (tracks.length === 0) {
        playTrack(track, { label: contextLabel, href: contextHref });
        return;
      }
      const startIndex = Math.max(0, tracks.findIndex((item) => item.id === track.id));
      playQueue(tracks, startIndex, { label: contextLabel, href: contextHref });
    } catch {
      playTrack(track, { label: contextLabel, href: contextHref });
    } finally {
      setPending(false);
    }
  }

  function handleLike(event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const nowLiked = toggleLike(track);
    if (nowLiked) {
      setJustLiked(true);
      window.setTimeout(() => setJustLiked(false), 280);
    }
  }

  const fabBase =
    'grid h-11 w-11 place-items-center rounded-full bg-accent text-[var(--color-accent-ink)] shadow-[0_6px_20px_-6px_rgba(0,0,0,.7)] transition-transform duration-150 ease-[var(--ease-out-quint)] hover:scale-105 active:scale-95 disabled:opacity-60';

  if (variant === 'row') {
    return (
      <button
        type="button"
        onClick={handlePlay}
        disabled={!track.playable || pending}
        aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
        title={track.playable ? (isCurrent && isPlaying ? 'Pause' : 'Play') : 'Not streamable'}
        className="press grid h-9 w-9 place-items-center rounded-full text-ink-1 transition-colors hover:bg-surface-3 hover:text-ink-0 disabled:opacity-40"
      >
        <Icon
          name={pending ? 'spinner' : isCurrent && isPlaying ? 'pause' : 'play'}
          size={16}
          className={pending ? 'spin' : ''}
        />
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1.5">
      <div className="touch-actions hidden items-center gap-1.5 group-hover:flex group-focus-within:flex">
        <button
          type="button"
          onClick={handleLike}
          aria-pressed={liked}
          aria-label={liked ? `Remove ${track.title} from liked` : `Like ${track.title}`}
          className={`grid h-9 w-9 place-items-center rounded-full bg-surface-1/85 backdrop-blur transition-colors hover:text-accent ${justLiked ? 'pop text-accent' : liked ? 'text-accent' : 'text-ink-1'}`}
          title={liked ? 'Unlike' : 'Like'}
        >
          <Icon name={liked ? 'heart-filled' : 'heart'} size={16} />
        </button>
        <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen((open) => !open);
          }}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`More options for ${track.title}`}
          className="grid h-9 w-9 place-items-center rounded-full bg-surface-1/80 text-ink-1 backdrop-blur transition hover:text-ink-0"
        >
          <Icon name="grip" size={16} />
        </button>
        {menuOpen && (
          <div
            role="menu"
            className="absolute bottom-11 right-0 z-30 w-52 overflow-hidden rounded-[12px] border border-line bg-surface-2 py-1 shadow-[0_18px_40px_-12px_rgba(0,0,0,.8)]"
          >
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] text-ink-0 hover:bg-surface-3"
              onClick={() => {
                addToQueue(track, 'next');
                setMenuOpen(false);
              }}
            >
              <Icon name="queue-add" size={15} /> Play next
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] text-ink-0 hover:bg-surface-3"
              onClick={() => {
                addToQueue(track, 'end');
                setMenuOpen(false);
              }}
            >
              <Icon name="queue" size={15} /> Add to queue
            </button>
            <a
              role="menuitem"
              href={`/track/${track.id}-${slug(track.title)}`}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-[13px] text-ink-0 hover:bg-surface-3"
            >
              <Icon name="info" size={15} /> Track page
            </a>
            {track.permalink_url && (
              <a
                role="menuitem"
                href={track.permalink_url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="flex w-full items-center gap-2.5 px-3 py-2 text-[13px] text-ink-0 hover:bg-surface-3"
              >
                <Icon name="external" size={15} /> View on SoundCloud
              </a>
            )}
          </div>
        )}
        </div>
      </div>
      <button
        type="button"
        onClick={handlePlay}
        disabled={!track.playable || pending}
        aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
        className={`${fabBase} touch-visible`}
        title={track.playable ? (isCurrent && isPlaying ? 'Pause' : 'Play') : 'Unavailable on the web player'}
      >
        <Icon name={pending ? 'spinner' : isCurrent && isPlaying ? 'pause' : 'play'} size={18} className={pending ? 'spin' : ''} />
      </button>
    </div>
  );
}

function slug(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}
