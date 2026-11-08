/**
 * Command-palette search: Ctrl/Cmd+K or "/" opens it from anywhere.
 * Debounced, cancels stale requests, keyboard-navigable, and it never blocks
 * navigation — Enter goes to the full search page if nothing is highlighted.
 *
 * The palette is controlled by the shell (the sidebar owns `open`) and renders
 * through a portal: it used to live inside the sidebar subtree, which is
 * `display:none` below `lg`, so on phones the dialog mounted but could never
 * be seen. A portal also puts it above the player bar and the drawers.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { usePlayer } from '../stores/player';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import type { Artist, Track } from '../lib/types';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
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

function clearRecent(): void {
  try {
    window.localStorage.removeItem(RECENT_KEY);
  } catch {
    /* ignore */
  }
}

export default function CommandSearch({ open, onOpenChange }: Props) {
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const [mounted, setMounted] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const playTrack = usePlayer((state) => state.playTrack);
  const listId = useId();

  useEffect(() => setMounted(true), []);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  // Global shortcuts: ⌘K / Ctrl-K, "/" outside a field, Escape to close, and
  // the `auralis:search` event the mobile header button dispatches.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onOpenChange(!open);
      } else if (event.key === '/' && !typing && !open) {
        event.preventDefault();
        onOpenChange(true);
      } else if (event.key === 'Escape' && open) {
        event.preventDefault();
        close();
      }
    }
    const onOpenEvent = () => onOpenChange(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('auralis:search', onOpenEvent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('auralis:search', onOpenEvent);
    };
  }, [open, close, onOpenChange]);

  // Open/close lifecycle: scroll lock, focus in, focus restored.
  useEffect(() => {
    if (!open) return;
    restoreFocus.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    setRecent(loadRecent());
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);

    function onTab(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onTab);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onTab);
      document.body.style.overflow = previousOverflow;
      restoreFocus.current?.focus?.();
    };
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

  // Reset the query when the palette closes, so the next open is clean.
  useEffect(() => {
    if (!open) {
      setQuery('');
      setHighlight(0);
    }
  }, [open]);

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
        label: `Search: ${query.trim()}`,
        href: `/search?q=${encodeURIComponent(query.trim())}`,
      });
      close();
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
      setHighlight((index) => (items.length === 0 ? 0 : Math.min(items.length - 1, index + 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((index) => Math.max(0, index - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setHighlight(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setHighlight(Math.max(0, items.length - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = items[highlight];
      if (item) choose(item);
      else if (query.trim()) window.location.href = `/search?q=${encodeURIComponent(query.trim())}`;
    }
  }

  if (!mounted) return null;

  const showRecent = query.trim().length < 2;

  return createPortal(
    open ? (
      <div
        className="animate-fade-in fixed inset-0 z-[var(--z-palette)] flex items-start justify-center bg-black/65 px-3 pt-[8vh] backdrop-blur-sm sm:px-4 sm:pt-[12vh]"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Search"
          className="animate-rise flex max-h-[min(76dvh,620px)] w-full max-w-[580px] flex-col overflow-hidden rounded-[16px] border border-line bg-surface-1 shadow-[0_40px_120px_-20px_rgba(0,0,0,.9)]"
        >
          <div className="field m-3 mb-0 shrink-0 gap-2.5 px-3">
            <Icon name="search" size={17} className="shrink-0 text-ink-2" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKey}
              placeholder="What do you want to hear?"
              className="h-11 min-w-0 flex-1 bg-transparent text-[15px] text-ink-0 outline-none"
              role="combobox"
              aria-expanded={items.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-label="Search query"
              aria-activedescendant={items[highlight] ? `${listId}-${highlight}` : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            {loading && <Icon name="spinner" size={15} className="spin shrink-0 text-ink-2" />}
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-ink-2 transition hover:bg-surface-3 hover:text-ink-0"
              >
                <Icon name="x-circle" size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={close}
              className="hidden shrink-0 rounded-[6px] border border-line px-1.5 py-0.5 font-mono text-[10px] text-ink-2 transition hover:border-line-strong hover:text-ink-0 sm:block"
            >
              ESC
            </button>
          </div>

          <p className="sr-only" role="status" aria-live="polite">
            {loading
              ? 'Searching'
              : query.trim().length >= 2
                ? `${items.length} ${items.length === 1 ? 'result' : 'results'}`
                : 'Type at least two characters'}
          </p>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2.5">
            {showRecent ? (
              <div>
                {recent.length > 0 ? (
                  <>
                    <div className="flex items-center justify-between px-2 pb-1">
                      <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-2">
                        Recent
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          clearRecent();
                          setRecent([]);
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-ink-2 transition hover:bg-surface-2 hover:text-ink-0"
                      >
                        Clear
                      </button>
                    </div>
                    <ul>
                      {recent.map((item) => (
                        <li key={item}>
                          <button
                            type="button"
                            onClick={() => {
                              setQuery(item);
                              inputRef.current?.focus();
                            }}
                            className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-2 text-left text-[13.5px] text-ink-1 transition hover:bg-surface-2 hover:text-ink-0"
                          >
                            <Icon name="clock" size={15} className="text-ink-2" />
                            <span className="truncate">{item}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="px-2 py-6 text-center text-[12.5px] leading-relaxed text-ink-2">
                    Type to search · <kbd className="font-mono">↑</kbd>{' '}
                    <kbd className="font-mono">↓</kbd> to move · <kbd className="font-mono">↵</kbd> to
                    open
                  </p>
                )}
              </div>
            ) : items.length === 0 && !loading ? (
              <p className="px-2 py-8 text-center text-[13px] text-ink-2">
                Nothing for “{query.trim()}”. Try a different word.
              </p>
            ) : (
              <ul id={listId} role="listbox" aria-label="Search results">
                {items.map((item, i) => {
                  const selected = i === highlight;
                  const key =
                    item.kind === 'track'
                      ? `t-${item.track.id}`
                      : item.kind === 'artist'
                        ? `a-${item.artist.id}`
                        : 'search-all';
                  return (
                    <li key={key} role="option" id={`${listId}-${i}`} aria-selected={selected}>
                      <button
                        type="button"
                        onMouseEnter={() => setHighlight(i)}
                        onClick={() => choose(item)}
                        tabIndex={-1}
                        className={`flex w-full items-center gap-3 rounded-[9px] px-2 py-2 text-left transition ${
                          selected ? 'bg-surface-2' : 'hover:bg-surface-2/60'
                        }`}
                      >
                        {item.kind === 'track' ? (
                          <>
                            <img
                              src={item.track.artwork.small || '/default-artwork.svg'}
                              alt=""
                              width={38}
                              height={38}
                              className="h-[38px] w-[38px] shrink-0 rounded-[6px] object-cover"
                              onError={(e) => {
                                e.currentTarget.onerror = null;
                                e.currentTarget.src = '/default-artwork.svg';
                              }}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13.5px] text-ink-0">
                                {item.track.title}
                              </span>
                              <span className="block truncate text-[11.5px] text-ink-2">
                                {item.track.artist.username}
                              </span>
                            </span>
                            <span className="hidden text-[11px] text-ink-2 nums sm:inline">
                              {formatDuration(item.track.duration_ms)}
                            </span>
                            <Icon name="play" size={13} className="shrink-0 text-ink-2" />
                          </>
                        ) : item.kind === 'artist' ? (
                          <>
                            {item.artist.avatar_url ? (
                              <img
                                src={item.artist.avatar_url}
                                alt=""
                                width={38}
                                height={38}
                                className="h-[38px] w-[38px] shrink-0 rounded-full object-cover"
                              />
                            ) : (
                              <div className="h-[38px] w-[38px] shrink-0 rounded-full bg-surface-3" />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13.5px] text-ink-0">
                                {item.artist.username}
                              </span>
                              <span className="block truncate text-[11.5px] text-ink-2">
                                Artist · {item.artist.track_count} tracks
                              </span>
                            </span>
                            <Icon name="chevron-right" size={14} className="shrink-0 text-ink-2" />
                          </>
                        ) : (
                          <>
                            <span className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[8px] bg-surface-3 text-ink-1">
                              <Icon name="search" size={16} />
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink-0">
                              See all results for “{item.query}”
                            </span>
                            <Icon name="chevron-right" size={14} className="shrink-0 text-ink-2" />
                          </>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-3 py-2 text-[10.5px] text-ink-2">
            <span className="hidden items-center gap-1.5 sm:flex">
              <kbd className="rounded border border-line px-1 font-mono">↑</kbd>
              <kbd className="rounded border border-line px-1 font-mono">↓</kbd>
              navigate
              <kbd className="ml-2 rounded border border-line px-1 font-mono">↵</kbd>
              open
            </span>
            <span className="truncate sm:text-right">SoundCloud catalogue</span>
          </div>
        </div>
      </div>
    ) : null,
    document.body,
  );
}
