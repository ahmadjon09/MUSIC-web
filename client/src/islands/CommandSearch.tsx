/**
 * Command-palette search: Ctrl/Cmd+K or "/" opens it from anywhere.
 * Debounced, cancels stale requests, keyboard-navigable, and it never blocks
 * navigation — Enter goes to the full search page if nothing is highlighted.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { usePlayer } from '../stores/player';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import type { Artist, Track } from '../lib/types';

interface Props {
  initialQuery?: string;
}

type Item =
  | { kind: 'track'; track: Track }
  | { kind: 'artist'; artist: Artist }
  | { kind: 'search'; query: string };

const RECENT_KEY = 'auralis.recentSearches.v1';

function loadRecent(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    return (JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]') as string[]).slice(0, 5);
  } catch {
    return [];
  }
}

function saveRecent(query: string): void {
  if (typeof window === 'undefined') return;
  const clean = query.trim();
  if (clean.length < 2) return;
  const next = [clean, ...loadRecent().filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 5);
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

export default function CommandSearch({ initialQuery = '' }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const playTrack = usePlayer((state) => state.playTrack);

  useEffect(() => setRecent(loadRecent()), []);

  // Global shortcuts.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen(true);
      } else if (event.key === '/' && !typing) {
        event.preventDefault();
        setOpen(true);
      } else if (event.key === 'Escape' && open) {
        setOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (open) {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  // Debounced fetch with cancellation of the previous request.
  useEffect(() => {
    const clean = query.trim();
    if (clean.length < 2) {
      setTracks([]);
      setArtists([]);
      setLoading(false);
      abortRef.current?.abort();
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const timer = window.setTimeout(async () => {
      try {
        const data = await api.suggestions(clean, controller.signal);
        if (controller.signal.aborted) return;
        setTracks(data.tracks.slice(0, 6));
        setArtists(data.artists.slice(0, 3));
        setHighlight(0);
      } catch {
        if (!controller.signal.aborted) {
          setTracks([]);
          setArtists([]);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    for (const track of tracks) list.push({ kind: 'track', track });
    for (const artist of artists) list.push({ kind: 'artist', artist });
    if (query.trim().length >= 2) list.push({ kind: 'search', query: query.trim() });
    return list;
  }, [tracks, artists, query]);

  function choose(item: Item) {
    if (item.kind === 'track') {
      saveRecent(query);
      playTrack(item.track, {
        queue: tracks,
        label: `Search: ${query}`,
        href: `/search?q=${encodeURIComponent(query)}`,
      });
      setOpen(false);
    } else if (item.kind === 'artist') {
      saveRecent(query);
      window.location.href = `/artist/${item.artist.id}-${item.artist.permalink || 'artist'}`;
    } else {
      saveRecent(item.query);
      window.location.href = `/search?q=${encodeURIComponent(item.query)}`;
    }
  }

  function onInputKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlight((index) => Math.min(items.length - 1, index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((index) => Math.max(0, index - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = items[highlight];
      if (item) choose(item);
      else if (query.trim()) window.location.href = `/search?q=${encodeURIComponent(query.trim())}`;
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="group flex w-full items-center gap-2.5 rounded-full border border-line bg-surface-2 px-3.5 py-2 text-left text-[13px] text-ink-2 transition hover:border-line-strong hover:bg-surface-3"
        aria-label="Open search"
      >
        <Icon name="search" size={16} />
        <span className="flex-1">Search tracks, artists, playlists</span>
        <kbd className="hidden rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-ink-2 sm:block">⌘K</kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-start justify-center bg-black/65 px-4 pt-[12vh] backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Search"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-[560px] overflow-hidden rounded-[16px] border border-line bg-surface-1 shadow-[0_40px_120px_-20px_rgba(0,0,0,.9)]">
            <div className="flex items-center gap-3 border-b border-line px-4">
              <Icon name={loading ? 'spinner' : 'search'} size={18} className={loading ? 'spin text-ink-2' : 'text-ink-2'} />
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onInputKey}
                placeholder="What do you want to hear?"
                className="h-[54px] flex-1 bg-transparent text-[15px] text-ink-0 outline-none placeholder:text-ink-2"
                aria-label="Search query"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" onClick={() => setOpen(false)} className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-ink-2 hover:text-ink-0">
                ESC
              </button>
            </div>

            <div className="max-h-[52vh] overflow-y-auto py-1.5">
              {query.trim().length < 2 ? (
                <div className="px-4 py-2">
                  {recent.length > 0 ? (
                    <>
                      <p className="px-1 pb-1 text-[10.5px] uppercase tracking-[0.1em] text-ink-2">Recent</p>
                      {recent.map((item) => (
                        <button
                          key={item}
                          type="button"
                          onClick={() => setQuery(item)}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-1 py-2 text-left text-[13.5px] text-ink-1 hover:bg-surface-2 hover:text-ink-0"
                        >
                          <Icon name="clock" size={15} /> {item}
                        </button>
                      ))}
                    </>
                  ) : (
                    <p className="px-1 py-3 text-center text-[12.5px] text-ink-2">
                      Type to search · <kbd className="font-mono">↑</kbd> <kbd className="font-mono">↓</kbd> to move · <kbd className="font-mono">↵</kbd> to open
                    </p>
                  )}
                </div>
              ) : items.length === 0 && !loading ? (
                <p className="px-4 py-8 text-center text-[13px] text-ink-2">Nothing for “{query}”. Try a different word.</p>
              ) : (
                <ul role="listbox" aria-label="Search results">
                  {items.map((item, i) => {
                    const selected = i === highlight;
                    const key =
                      item.kind === 'track' ? `t-${item.track.id}` : item.kind === 'artist' ? `a-${item.artist.id}` : 'search-all';
                    return (
                      <li key={key} role="option" aria-selected={selected}>
                        <button
                          type="button"
                          onMouseEnter={() => setHighlight(i)}
                          onClick={() => choose(item)}
                          className={`flex w-full items-center gap-3 px-3 py-2 text-left transition ${selected ? 'bg-surface-2' : ''}`}
                        >
                          {item.kind === 'track' ? (
                            <>
                              {item.track.artwork.small ? (
                                <img src={item.track.artwork.small} alt="" width={38} height={38} className="h-[38px] w-[38px] rounded-[6px] object-cover" />
                              ) : (
                                <div className="h-[38px] w-[38px] rounded-[6px] bg-surface-3" />
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13.5px] text-ink-0">{item.track.title}</span>
                                <span className="block truncate text-[11.5px] text-ink-2">{item.track.artist.username}</span>
                              </span>
                              <span className="text-[11px] text-ink-2 nums">{formatDuration(item.track.duration_ms)}</span>
                              <Icon name="play" size={14} className="text-ink-2" />
                            </>
                          ) : item.kind === 'artist' ? (
                            <>
                              {item.artist.avatar_url ? (
                                <img src={item.artist.avatar_url} alt="" width={38} height={38} className="h-[38px] w-[38px] rounded-full object-cover" />
                              ) : (
                                <div className="h-[38px] w-[38px] rounded-full bg-surface-3" />
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13.5px] text-ink-0">{item.artist.username}</span>
                                <span className="block text-[11.5px] text-ink-2">Artist · {item.artist.track_count} tracks</span>
                              </span>
                              <Icon name="chevron-right" size={14} className="text-ink-2" />
                            </>
                          ) : (
                            <>
                              <span className="grid h-[38px] w-[38px] place-items-center rounded-[8px] bg-surface-3 text-ink-1">
                                <Icon name="search" size={16} />
                              </span>
                              <span className="flex-1 text-[13.5px] text-ink-0">
                                See all results for “{item.query}”
                              </span>
                              <Icon name="chevron-right" size={14} className="text-ink-2" />
                            </>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
