/**
 * Lyrics panel with staged loading (the server does ID3 → LRCLIB), synced
 * highlighting and click-to-seek. Falls back to a designed empty state.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { usePlayer } from '../stores/player';
import { Icon } from './Icon';
import type { Lyrics, Track } from '../lib/types';

type Stage = 'tags' | 'searching' | 'ready' | 'empty' | 'error';

function useLyrics(track: Track) {
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [stage, setStage] = useState<Stage>('tags');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLyrics(null);
    setError(null);
    setStage('tags');
    const searchTimer = window.setTimeout(
      () => setStage((current) => (current === 'tags' ? 'searching' : current)),
      900,
    );
    api
      .lyrics(track.id)
      .then((result) => {
        if (cancelled) return;
        setLyrics(result);
        setStage(result.type === 'none' ? 'empty' : 'ready');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Lyrics could not be loaded.');
        setStage('error');
      })
      .finally(() => window.clearTimeout(searchTimer));
    return () => {
      cancelled = true;
      window.clearTimeout(searchTimer);
    };
  }, [track.id]);

  return { lyrics, stage, error, setStage };
}

export function LyricsPanel({ track, onClose }: { track: Track; onClose: () => void }) {
  const { lyrics, stage, error, setStage } = useLyrics(track);
  const currentTime = usePlayer((state) => state.currentTime);
  const seek = usePlayer((state) => state.seek);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const userScrolledAt = useRef(0);

  const activeIndex = useMemo(() => {
    if (!lyrics || lyrics.type !== 'synced') return -1;
    let index = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      const line = lyrics.lines[i]!;
      if (line.t !== null && line.t <= currentTime + 0.15) index = i;
      else if (line.t !== null) break;
    }
    return index;
  }, [lyrics, currentTime]);

  // Auto-scroll, but yield to the user for a few seconds after they scroll.
  useEffect(() => {
    if (activeIndex < 0) return;
    if (Date.now() - userScrolledAt.current < 4000) return;
    const node = activeRef.current;
    const scroller = scrollerRef.current;
    if (!node || !scroller) return;
    const offset = node.offsetTop - scroller.clientHeight * 0.42 + node.clientHeight / 2;
    scroller.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
  }, [activeIndex]);

  return (
    <aside
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[420px] flex-col border-l border-line bg-surface-1 shadow-[-24px_0_60px_-30px_rgba(0,0,0,.9)]"
      aria-label="Lyrics"
    >
      <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="min-w-0">
          <h2 className="line-clamp-1 text-[15px] font-semibold">{track.title}</h2>
          <p className="line-clamp-1 text-[11.5px] text-ink-2">
            {track.artist.username}
            {lyrics?.source && lyrics.type !== 'none' && (
              <> · {lyrics.source.startsWith('id3') ? 'from track tags' : 'via LRCLIB'}</>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close lyrics"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-1 hover:bg-surface-2 hover:text-ink-0"
        >
          <Icon name="close" size={16} />
        </button>
      </header>

      <div
        ref={scrollerRef}
        onScroll={() => {
          userScrolledAt.current = Date.now();
        }}
        className="flex-1 overflow-y-auto px-5 py-6"
      >
        {stage === 'tags' || stage === 'searching' ? (
          <div className="space-y-3" aria-busy="true" aria-live="polite">
            <p className="text-[12.5px] text-ink-2">{stage === 'tags' ? 'Reading track tags…' : 'Searching lyrics…'}</p>
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="skeleton h-3.5" style={{ width: `${55 + ((i * 17) % 40)}%` }} />
            ))}
          </div>
        ) : stage === 'empty' ? (
          <div className="rounded-[14px] border border-line bg-surface-2 p-6 text-center">
            <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-surface-3 text-ink-2">
              <Icon name="lyrics" size={20} />
            </div>
            <h3 className="text-[14px] font-medium">No lyrics for this one</h3>
            <p className="mx-auto mt-1.5 max-w-[26ch] text-[12.5px] leading-relaxed text-ink-2">
              Nothing embedded in the file and nothing found in the public lyric databases. Instrumental?
            </p>
            <a
              href={`https://www.google.com/search?q=${encodeURIComponent(`${track.artist.username} ${track.title} lyrics`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] text-accent hover:underline"
            >
              Search the web <Icon name="external" size={13} />
            </a>
          </div>
        ) : stage === 'error' ? (
          <div className="rounded-[14px] border border-line bg-surface-2 p-6 text-center">
            <p className="text-[13px] text-ink-1">{error}</p>
            <button
              type="button"
              onClick={() => setStage('tags')}
              className="mt-3 rounded-full bg-surface-3 px-3 py-1.5 text-[12px] text-ink-0"
            >
              Try again
            </button>
          </div>
        ) : lyrics ? (
          lyrics.type === 'synced' ? (
            <ol className="space-y-1 pb-16">
              {lyrics.lines.map((line, i) => (
                <li key={`${line.t}-${i}`}>
                  <button
                    ref={i === activeIndex ? activeRef : undefined}
                    type="button"
                    onClick={() => line.t !== null && seek(line.t)}
                    className={`block w-full rounded-[8px] px-2 py-1.5 text-left text-[15px] leading-[1.45] transition-colors ${
                      i === activeIndex
                        ? 'bg-accent-soft font-semibold text-ink-0'
                        : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1'
                    }`}
                    aria-current={i === activeIndex ? 'true' : undefined}
                  >
                    {line.text}
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <div className="space-y-2.5 pb-16 text-[14px] leading-[1.6] text-ink-1">
              {lyrics.lines.map((line, i) => (
                <p key={i}>{line.text}</p>
              ))}
            </div>
          )
        ) : null}
      </div>
    </aside>
  );
}

/**
 * The same lyric sheet, laid out as a page column instead of a drawer.
 * Used on track pages where lyrics deserve their own block of the grid.
 */
export function LyricsSection({ track }: { track: Track }) {
  const { lyrics, stage, error, setStage } = useLyrics(track);
  const currentTime = usePlayer((state) => state.currentTime);
  const seek = usePlayer((state) => state.seek);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const userScrolledAt = useRef(0);

  const activeIndex = useMemo(() => {
    if (!lyrics || lyrics.type !== 'synced') return -1;
    let index = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      const line = lyrics.lines[i]!;
      if (line.t !== null && line.t <= currentTime + 0.15) index = i;
      else if (line.t !== null) break;
    }
    return index;
  }, [lyrics, currentTime]);

  useEffect(() => {
    if (activeIndex < 0) return;
    if (Date.now() - userScrolledAt.current < 4000) return;
    const node = activeRef.current;
    const scroller = scrollerRef.current;
    if (!node || !scroller) return;
    const offset = node.offsetTop - scroller.clientHeight * 0.42 + node.clientHeight / 2;
    scroller.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
  }, [activeIndex]);

  return (
    <section className="flex h-full flex-col" aria-label="Lyrics">
      <header className="flex items-baseline justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="text-[13px] font-semibold">Lyrics</h2>
        {lyrics?.source && lyrics.type !== 'none' && (
          <span className="text-[11px] text-ink-2">
            {lyrics.source.startsWith('id3') ? 'from track tags' : 'via LRCLIB'}
          </span>
        )}
      </header>

      <div
        ref={scrollerRef}
        onScroll={() => {
          userScrolledAt.current = Date.now();
        }}
        className="flex-1 overflow-y-auto px-4 py-4"
      >
        {stage === 'tags' || stage === 'searching' ? (
          <div className="space-y-3" aria-busy="true" aria-live="polite">
            <p className="text-[12px] text-ink-2">
              {stage === 'tags' ? 'Reading track tags…' : 'Searching lyrics…'}
            </p>
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton h-3" style={{ width: `${50 + ((i * 19) % 45)}%` }} />
            ))}
          </div>
        ) : stage === 'empty' ? (
          <div className="py-6 text-center">
            <p className="text-[13px] font-medium">No lyrics for this one</p>
            <p className="mx-auto mt-1.5 max-w-[30ch] text-[12px] leading-relaxed text-ink-2">
              Nothing embedded in the file and nothing in the public lyric databases. Probably instrumental.
            </p>
            <a
              href={`https://www.google.com/search?q=${encodeURIComponent(`${track.artist.username} ${track.title} lyrics`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex items-center gap-1.5 text-[12px] text-accent hover:underline"
            >
              Search the web <Icon name="external" size={12} />
            </a>
          </div>
        ) : stage === 'error' ? (
          <div className="py-6 text-center">
            <p className="text-[12.5px] text-ink-1">{error}</p>
            <button
              type="button"
              onClick={() => setStage('tags')}
              className="mt-3 rounded-full bg-surface-3 px-3 py-1.5 text-[12px] text-ink-0"
            >
              Try again
            </button>
          </div>
        ) : lyrics?.type === 'synced' ? (
          <ol className="space-y-0.5">
            {lyrics.lines.map((line, i) => (
              <li key={`${line.t}-${i}`}>
                <button
                  ref={i === activeIndex ? activeRef : undefined}
                  type="button"
                  onClick={() => line.t !== null && seek(line.t)}
                  className={`block w-full rounded-[8px] px-2 py-1.5 text-left text-[13.5px] leading-[1.45] transition-colors ${
                    i === activeIndex
                      ? 'bg-accent-soft font-semibold text-ink-0'
                      : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1'
                  }`}
                  aria-current={i === activeIndex ? 'true' : undefined}
                >
                  {line.text}
                </button>
              </li>
            ))}
          </ol>
        ) : lyrics ? (
          <div className="space-y-2 text-[13px] leading-[1.6] text-ink-1">
            {lyrics.lines.map((line, i) => (
              <p key={i}>{line.text}</p>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
