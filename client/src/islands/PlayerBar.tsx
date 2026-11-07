/**
 * The persistent player. Mounted once, kept alive across route changes with
 * transition:persist, so audio never restarts on navigation.
 *
 * Layout: now-playing · transport · utilities, collapsing to a mini-player
 * below 768px that expands into the full-screen view.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../lib/player';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { QueuePanel } from './QueuePanel';
import { LyricsPanel } from './LyricsPanel';
import { FullPlayer } from './FullPlayer';
import type { Track } from '../lib/types';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

function Slider({
  value,
  max,
  onChange,
  onCommit,
  label,
  ariaText,
  buffered = 0,
  className = '',
  step = 0.01,
}: {
  value: number;
  max: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  label: string;
  ariaText: string;
  buffered?: number;
  className?: string;
  step?: number;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const safeMax = max > 0 ? max : 1;
  const fraction = Math.min(1, Math.max(0, value / safeMax));
  const bufferedFraction = Math.min(1, Math.max(0, buffered / safeMax));

  const valueFromEvent = useCallback(
    (clientX: number) => {
      const rect = ref.current?.getBoundingClientRect();
      if (!rect || rect.width === 0) return 0;
      return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * safeMax;
    },
    [safeMax],
  );

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    onChange(valueFromEvent(event.clientX));
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    onChange(valueFromEvent(event.clientX));
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    setDragging(false);
    onCommit?.(valueFromEvent(event.clientX));
  }

  function handleKey(event: React.KeyboardEvent<HTMLDivElement>) {
    const delta = event.shiftKey ? safeMax * 0.1 : safeMax * 0.02;
    let next: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = Math.min(safeMax, value + delta);
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = Math.max(0, value - delta);
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = safeMax;
    if (next !== null) {
      event.preventDefault();
      event.stopPropagation();
      onChange(next);
      onCommit?.(next);
    }
  }

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(safeMax)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={ariaText}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onKeyDown={handleKey}
      className={`group relative flex h-5 cursor-pointer touch-none items-center ${className}`}
      data-step={step}
    >
      <div className="relative h-1 w-full overflow-hidden rounded-full bg-surface-4 transition-[height] group-hover:h-1.5">
        <div className="absolute inset-y-0 left-0 rounded-full bg-surface-4" style={{ width: `${bufferedFraction * 100}%`, opacity: 0.9 }} />
        <div className="absolute inset-y-0 left-0 rounded-full bg-[var(--color-accent)]" style={{ width: `${fraction * 100}%` }} />
      </div>
      <span
        className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-0 opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        style={{ left: `${fraction * 100}%` }}
      />
    </div>
  );
}

export default function PlayerBar() {
  const {
    queue,
    index,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    volume,
    muted,
    repeat,
    shuffle,
    rate,
    error,
    originLabel,
    originHref,
  } = usePlayer();

  const toggle = usePlayer((state) => state.toggle);
  const next = usePlayer((state) => state.next);
  const previous = usePlayer((state) => state.previous);
  const seek = usePlayer((state) => state.seek);
  const setVolume = usePlayer((state) => state.setVolume);
  const toggleMute = usePlayer((state) => state.toggleMute);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const cycleRepeat = usePlayer((state) => state.cycleRepeat);
  const setRate = usePlayer((state) => state.setRate);
  const clearQueue = usePlayer((state) => state.clearQueue);

  const track = queue[index] ?? null;
  const liked = useLibrary((state) => (track ? Boolean(state.liked[track.id]) : false));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const [buffered, setBuffered] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const [showQueue, setShowQueue] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showSpeed, setShowSpeed] = useState(false);
  const [fullPlayerOpen, setFullPlayerOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [marquee, setMarquee] = useState(false);
  const titleRef = useRef<HTMLSpanElement | null>(null);

  // Mount the engine once, hydrate local state, and keep buffered ranges fresh.
  useEffect(() => {
    engine.mount();
    useLibrary.getState().hydrate();
    const interval = window.setInterval(() => setBuffered(engine.bufferedFraction() * (duration || 0)), 900);
    return () => {
      window.clearInterval(interval);
      engine.unmount();
    };
  }, []);

  // Announce track changes to screen readers.
  useEffect(() => {
    if (track) setAnnouncement(`Now playing ${track.title} by ${track.artist.username}`);
  }, [track?.id]);

  // Detect overflow for the marquee (only in the player, as specified).
  useEffect(() => {
    const node = titleRef.current;
    if (!node) return;
    setMarquee(node.scrollWidth > node.clientWidth + 4);
  }, [track?.id]);

  // Keyboard shortcuts (ignored while typing).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      const state = usePlayer.getState();
      switch (event.key.toLowerCase()) {
        case ' ':
        case 'k':
          event.preventDefault();
          state.toggle();
          break;
        case 'arrowright':
          if (event.shiftKey) state.next();
          else state.seek(Math.min(state.duration || Infinity, state.currentTime + 5));
          event.preventDefault();
          break;
        case 'arrowleft':
          if (event.shiftKey) state.previous();
          else state.seek(Math.max(0, state.currentTime - 5));
          event.preventDefault();
          break;
        case 'arrowup':
          event.preventDefault();
          state.setVolume(Math.min(1, state.volume + 0.05));
          break;
        case 'arrowdown':
          event.preventDefault();
          state.setVolume(Math.max(0, state.volume - 0.05));
          break;
        case 'm':
          state.toggleMute();
          break;
        case 'n':
          state.next();
          break;
        case 'p':
          state.previous();
          break;
        case 's':
          state.toggleShuffle();
          break;
        case 'r':
          state.cycleRepeat();
          break;
        case 'l':
          if (state.queue[state.index]) useLibrary.getState().toggleLike(state.queue[state.index]!);
          break;
        case '?':
          document.dispatchEvent(new CustomEvent('auralis:shortcuts'));
          break;
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const displayTime = scrub ?? currentTime;
  const durationForUi = duration || (track ? track.duration_ms / 1000 : 0);

  const nowPlaying = useMemo(() => {
    if (!track) return null;
    return (
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          className="group relative shrink-0 overflow-hidden rounded-[10px] focus-visible:outline-offset-2"
          onClick={() => setFullPlayerOpen(true)}
          aria-label="Open full player"
        >
          {track.artwork.small ? (
            <img src={track.artwork.small} alt="" width={52} height={52} className="h-[52px] w-[52px] object-cover" />
          ) : (
            <div className="h-[52px] w-[52px] bg-surface-3" />
          )}
          <span className="absolute inset-0 grid place-items-center bg-black/45 opacity-0 transition group-hover:opacity-100">
            <Icon name="expand" size={16} />
          </span>
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span ref={titleRef} className="line-clamp-1 text-[13.5px] font-medium text-ink-0" data-overflow={marquee}>
              {track.title}
            </span>
            {!track.playable && (
              <span className="shrink-0 rounded bg-surface-3 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-2">
                n/a
              </span>
            )}
          </div>
          <a
            href={`/artist/${track.artist.id}-${track.artist.permalink || 'artist'}`}
            className="line-clamp-1 text-[12px] text-ink-1 hover:text-ink-0"
          >
            {track.artist.username}
          </a>
        </div>
        <button
          type="button"
          onClick={() => toggleLike(track)}
          aria-pressed={liked}
          aria-label={liked ? 'Unlike this track' : 'Like this track'}
          className={`ml-1 hidden h-8 w-8 shrink-0 place-items-center rounded-full transition sm:grid ${liked ? 'text-accent' : 'text-ink-2 hover:text-ink-0'}`}
        >
          <Icon name={liked ? 'heart-filled' : 'heart'} size={16} />
        </button>
      </div>
    );
  }, [track, liked, marquee]);

  if (fullPlayerOpen && track) {
    return (
      <>
        <FullPlayer onClose={() => setFullPlayerOpen(false)} />
        <div className="hidden">{nowPlayingForA11y(track)}</div>
        <PlayerShell />
      </>
    );
  }

  function nowPlayingForA11y(t: Track) {
    return <span className="sr-only">{`Full player open for ${t.title}`}</span>;
  }

  function PlayerShell() {
    return (
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface-1/95 backdrop-blur-md safe-bottom">
        <p className="sr-only" role="status" aria-live="polite">{announcement}</p>

        {/* Desktop */}
        <div className="hidden h-[88px] items-center gap-4 px-4 lg:flex">
          <div className="w-[min(30%,340px)] min-w-[200px]">{nowPlaying ?? <EmptyHint />}</div>

          <div className="flex flex-1 flex-col items-center gap-1.5">
            <div className="flex items-center gap-2">
              <IconButton label={shuffle ? 'Shuffle on' : 'Shuffle off'} active={shuffle} onClick={toggleShuffle}>
                <Icon name="shuffle" size={17} />
              </IconButton>
              <IconButton label="Previous track" onClick={previous} disabled={!track}>
                <Icon name="prev" size={18} />
              </IconButton>
              <button
                type="button"
                onClick={toggle}
                disabled={!track}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="grid h-11 w-11 place-items-center rounded-full bg-ink-0 text-surface-0 transition hover:scale-105 active:scale-95 disabled:opacity-40"
              >
                {isBuffering ? (
                  <Icon name="spinner" size={18} className="spin" />
                ) : (
                  <Icon name={isPlaying ? 'pause' : 'play'} size={18} />
                )}
              </button>
              <IconButton label="Next track" onClick={() => next()} disabled={!track}>
                <Icon name="next" size={18} />
              </IconButton>
              <IconButton label={`Repeat ${repeat}`} active={repeat !== 'off'} onClick={cycleRepeat}>
                <Icon name={repeat === 'one' ? 'repeat-one' : 'repeat'} size={17} />
              </IconButton>
            </div>
            <div className="flex w-full max-w-[560px] items-center gap-2.5">
              <span className="w-10 text-right text-[11px] text-ink-2 nums">{formatDuration(displayTime * 1000)}</span>
              <Slider
                className="flex-1"
                value={displayTime}
                max={durationForUi}
                buffered={buffered}
                label="Seek"
                ariaText={`${formatDuration(displayTime * 1000)} of ${formatDuration(durationForUi * 1000)}`}
                onChange={setScrub}
                onCommit={(value) => {
                  seek(value);
                  setScrub(null);
                }}
              />
              <span className="w-10 text-[11px] text-ink-2 nums">{formatDuration(durationForUi * 1000)}</span>
            </div>
          </div>

          <div className="flex w-[min(30%,340px)] items-center justify-end gap-1">
            <IconButton label="Lyrics" active={showLyrics} onClick={() => { setShowLyrics((open) => !open); setShowQueue(false); }}>
              <Icon name="lyrics" size={17} />
            </IconButton>
            <IconButton label="Queue" active={showQueue} onClick={() => { setShowQueue((open) => !open); setShowLyrics(false); }}>
              <Icon name="queue" size={17} />
            </IconButton>
            <div className="relative">
              <IconButton label={`Playback speed ${rate}x`} active={rate !== 1} onClick={() => setShowSpeed((open) => !open)}>
                <span className="text-[11px] font-semibold">{rate}×</span>
              </IconButton>
              {showSpeed && (
                <div className="absolute bottom-11 right-0 w-28 overflow-hidden rounded-[10px] border border-line bg-surface-2 py-1">
                  {SPEEDS.map((speed) => (
                    <button
                      key={speed}
                      type="button"
                      onClick={() => { setRate(speed); setShowSpeed(false); }}
                      className={`block w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-surface-3 ${speed === rate ? 'text-accent' : 'text-ink-0'}`}
                    >
                      {speed}×
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="ml-1 flex items-center gap-1.5">
              <IconButton label={muted ? 'Unmute' : 'Mute'} onClick={toggleMute}>
                <Icon name={muted || volume === 0 ? 'volume-mute' : 'volume'} size={17} />
              </IconButton>
              <Slider
                className="w-20"
                value={muted ? 0 : volume}
                max={1}
                label="Volume"
                ariaText={`${Math.round((muted ? 0 : volume) * 100)} percent`}
                onChange={setVolume}
              />
            </div>
            <IconButton label="Clear queue" onClick={clearQueue} disabled={queue.length === 0}>
              <Icon name="trash" size={16} />
            </IconButton>
          </div>
        </div>

        {/* Mobile mini-player */}
        <div className="flex h-[64px] items-center gap-3 px-3 lg:hidden">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
            onClick={() => setFullPlayerOpen(true)}
            aria-label="Expand player"
          >
            {track?.artwork.small ? (
              <img src={track.artwork.small} alt="" width={44} height={44} className="h-11 w-11 rounded-[8px] object-cover" />
            ) : (
              <div className="h-11 w-11 rounded-[8px] bg-surface-3" />
            )}
            <div className="min-w-0">
              <p className="line-clamp-1 text-[13px] font-medium">{track?.title ?? 'Nothing playing'}</p>
              <p className="line-clamp-1 text-[11.5px] text-ink-1">{track?.artist.username ?? 'Pick a track'}</p>
            </div>
          </button>
          <button type="button" onClick={toggle} disabled={!track} aria-label={isPlaying ? 'Pause' : 'Play'} className="grid h-10 w-10 place-items-center rounded-full bg-ink-0 text-surface-0 disabled:opacity-40">
            {isBuffering ? <Icon name="spinner" size={16} className="spin" /> : <Icon name={isPlaying ? 'pause' : 'play'} size={16} />}
          </button>
          <button type="button" onClick={() => next()} disabled={!track} aria-label="Next track" className="grid h-10 w-10 place-items-center rounded-full text-ink-0 disabled:opacity-40">
            <Icon name="next" size={16} />
          </button>
        </div>

        {/* Mobile progress hairline */}
        <div className="absolute inset-x-0 top-0 h-0.5 bg-surface-3 lg:hidden" aria-hidden="true">
          <div
            className="h-full bg-[var(--color-accent)]"
            style={{ width: `${durationForUi > 0 ? Math.min(100, (currentTime / durationForUi) * 100) : 0}%` }}
          />
        </div>

        {error && (
          <div className="pointer-events-none absolute inset-x-0 -top-11 flex justify-center px-4">
            <p className="pointer-events-auto rounded-full border border-line bg-surface-2 px-3.5 py-1.5 text-[12px] text-ink-1 shadow-lg">
              {error}
            </p>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <PlayerShell />
      {showQueue && <QueuePanel onClose={() => setShowQueue(false)} originLabel={originLabel} originHref={originHref} />}
      {showLyrics && track && <LyricsPanel track={track} onClose={() => setShowLyrics(false)} />}
      {fullPlayerOpen && track && <FullPlayer onClose={() => setFullPlayerOpen(false)} />}
    </>
  );
}

function EmptyHint() {
  return (
    <div className="flex items-center gap-3 text-ink-2">
      <div className="h-[52px] w-[52px] rounded-[10px] bg-surface-2" aria-hidden="true" />
      <div className="text-[12.5px] leading-tight">
        <p className="text-ink-1">Nothing playing</p>
        <p>Choose a track to start</p>
      </div>
    </div>
  );
}

function IconButton({
  children,
  label,
  onClick,
  active = false,
  disabled = false,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active || undefined}
      title={label}
      className={`relative grid h-9 w-9 place-items-center rounded-full transition disabled:opacity-35 ${active ? 'text-accent' : 'text-ink-1 hover:text-ink-0'}`}
    >
      {children}
      {active && <span className="absolute bottom-1 h-1 w-1 rounded-full bg-accent" aria-hidden="true" />}
    </button>
  );
}
