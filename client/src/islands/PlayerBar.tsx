/**
 * The persistent player. Mounted once, kept alive across route changes with
 * transition:persist, so audio never restarts on navigation.
 *
 * Layout: now-playing · transport · utilities (88px, three zones), collapsing
 * to a 64px mini-player below lg that expands into the full-screen view.
 *
 * Two shell rules this file has to respect:
 *  · on desktop the bar starts at the sidebar edge (`lg:left-[var(--sidebar-w)]`),
 *    otherwise it covers the sidebar's status and legal footer;
 *  · on phones the player sits above --tab-h; drawers reserve both bars.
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
}: {
  value: number;
  max: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  label: string;
  ariaText: string;
  buffered?: number;
  className?: string;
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
    if (!dragging) return;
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
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={Math.round(safeMax)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={ariaText}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKey}
      className={`group relative flex h-6 cursor-pointer touch-none items-center rounded-full ${className}`}
    >
      <div className="relative h-1 w-full overflow-hidden rounded-full bg-surface-4 transition-[height] duration-150 group-hover:h-1.5 group-focus-visible:h-1.5">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-surface-4"
          style={{ width: `${bufferedFraction * 100}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-[var(--color-accent)]"
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
      <span
        className={`pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-0 shadow-[0_1px_4px_rgba(0,0,0,.6)] transition-opacity ${
          dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
        }`}
        style={{ left: `${fraction * 100}%` }}
      />
    </div>
  );
}

function EmptyHint() {
  return (
    <div className="flex items-center gap-3 text-ink-2">
      <div className="h-[52px] w-[52px] shrink-0 rounded-[10px] bg-surface-2" aria-hidden="true" />
      <div className="text-[12.5px] leading-tight">
        <p className="text-ink-1">Nothing playing</p>
        <p className="mt-0.5">Choose a track to start</p>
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
  className = '',
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active || undefined}
      title={label}
      className={`icon-btn relative h-9 w-9 ${active ? 'text-accent hover:text-accent' : ''} ${className}`}
    >
      {children}
      {active && (
        <span className="absolute bottom-0.5 h-1 w-1 rounded-full bg-accent" aria-hidden="true" />
      )}
    </button>
  );
}

export default function PlayerBar() {
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const isBuffering = usePlayer((state) => state.isBuffering);
  const currentTime = usePlayer((state) => state.currentTime);
  const duration = usePlayer((state) => state.duration);
  const volume = usePlayer((state) => state.volume);
  const muted = usePlayer((state) => state.muted);
  const repeat = usePlayer((state) => state.repeat);
  const shuffle = usePlayer((state) => state.shuffle);
  const rate = usePlayer((state) => state.rate);
  const error = usePlayer((state) => state.error);
  const originLabel = usePlayer((state) => state.originLabel);
  const originHref = usePlayer((state) => state.originHref);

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
  useEffect(() => {
    const revealPage = () => setFullPlayerOpen(false);
    document.addEventListener('astro:page-load', revealPage);
    return () => document.removeEventListener('astro:page-load', revealPage);
  }, []);

  const [announcement, setAnnouncement] = useState('');
  const [marquee, setMarquee] = useState(false);
  const titleRef = useRef<HTMLSpanElement | null>(null);

  // Mount the engine once, hydrate local state, and keep buffered ranges fresh.
  useEffect(() => {
    engine.mount();
    useLibrary.getState().hydrate();
    const interval = window.setInterval(
      () => setBuffered(engine.bufferedFraction() * (duration || 0)),
      900,
    );
    return () => {
      window.clearInterval(interval);
      // Do not unmount audio engine here so audio keeps playing continuously across pages
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Announce track changes to screen readers.
  useEffect(() => {
    if (track) setAnnouncement(`Now playing ${track.title} by ${track.artist.username}`);
  }, [track?.id]);

  // Detect overflow for the marquee (only in the player).
  useEffect(() => {
    const node = titleRef.current;
    if (!node) return;
    setMarquee(node.scrollWidth > node.clientWidth + 4);
  }, [track?.id]);

  // Close the speed menu when clicking elsewhere.
  useEffect(() => {
    if (!showSpeed) return;
    const onDown = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('[data-speed-menu]')) setShowSpeed(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showSpeed]);

  // Keyboard shortcuts (ignored while typing).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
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
  const progressPercent = durationForUi > 0 ? Math.min(100, (currentTime / durationForUi) * 100) : 0;

  const nowPlaying = useMemo(() => {
    if (!track) return null;
    return (
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          className="group relative shrink-0 overflow-hidden rounded-[10px] outline-offset-2"
          onClick={() => setFullPlayerOpen(true)}
          aria-label="Open full player"
        >
          <img
            src={track.artwork.small || '/default-artwork.svg'}
            alt=""
            width={52}
            height={52}
            className="h-[52px] w-[52px] object-cover"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = '/default-artwork.svg';
            }}
          />
          <span className="absolute inset-0 grid place-items-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            <Icon name="expand" size={16} />
          </span>
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              ref={titleRef}
              className="line-clamp-1 text-[13.5px] font-medium text-ink-0"
              data-overflow={marquee}
              title={track.title}
            >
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
            className="line-clamp-1 text-[12px] text-ink-1 transition-colors hover:text-ink-0"
          >
            {track.artist.username}
          </a>
        </div>
        <button
          type="button"
          onClick={() => toggleLike(track)}
          aria-pressed={liked}
          aria-label={liked ? 'Unlike this track' : 'Like this track'}
          title={liked ? 'Unlike' : 'Like'}
          className={`ml-1 hidden h-8 w-8 shrink-0 place-items-center rounded-full transition-colors sm:grid ${
            liked ? 'text-accent' : 'text-ink-2 hover:bg-surface-2 hover:text-ink-0'
          }`}
        >
          <Icon name={liked ? 'heart-filled' : 'heart'} size={16} />
        </button>
      </div>
    );
  }, [track, liked, marquee]);

  return (
    <>
      <div
        className="fixed inset-x-0 bottom-[var(--tab-h)] z-[var(--z-player)] border-t border-line bg-surface-1/95 backdrop-blur-md transition-[left] duration-200 ease-[var(--ease-out-quint)] motion-reduce:transition-none lg:left-[var(--sidebar-w)]"
        role="region"
        aria-label="Player"
      >
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>

        {/* Mobile progress hairline, above the mini-player. */}
        <div className="absolute inset-x-0 top-0 h-0.5 bg-surface-3 lg:hidden" aria-hidden="true">
          <div
            className="h-full bg-[var(--color-accent)] transition-[width] duration-200 ease-linear"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* ── Desktop ─────────────────────────────────────────────────── */}
        <div className="hidden h-[88px] items-center gap-4 px-4 lg:flex">
          <div className="w-[min(28%,320px)] min-w-[180px] shrink-0">
            {nowPlaying ?? <EmptyHint />}
          </div>

          <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <div className="flex items-center gap-1.5">
              <IconButton
                label={shuffle ? 'Shuffle on' : 'Shuffle off'}
                active={shuffle}
                onClick={toggleShuffle}
              >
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
                className="mx-1 grid h-11 w-11 place-items-center rounded-full bg-ink-0 text-surface-0 transition-transform duration-150 hover:scale-105 active:scale-95 disabled:opacity-40"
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
              <IconButton
                label={`Repeat ${repeat}`}
                active={repeat !== 'off'}
                onClick={cycleRepeat}
              >
                <Icon name={repeat === 'one' ? 'repeat-one' : 'repeat'} size={17} />
              </IconButton>
            </div>
            <div className="flex w-full max-w-[560px] items-center gap-2.5">
              <span className="w-10 shrink-0 text-right text-[11px] text-ink-2 nums">
                {formatDuration(displayTime * 1000)}
              </span>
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
              <span className="w-10 shrink-0 text-[11px] text-ink-2 nums">
                {formatDuration(durationForUi * 1000)}
              </span>
            </div>
          </div>

          <div className="flex w-[min(28%,320px)] shrink-0 items-center justify-end gap-0.5">
            <IconButton
              label="Lyrics"
              active={showLyrics}
              onClick={() => {
                setShowLyrics((open) => !open);
                setShowQueue(false);
              }}
              className="hidden xl:grid"
            >
              <Icon name="lyrics" size={17} />
            </IconButton>
            <IconButton
              label="Queue"
              active={showQueue}
              onClick={() => {
                setShowQueue((open) => !open);
                setShowLyrics(false);
              }}
            >
              <Icon name="queue" size={17} />
            </IconButton>
            <div className="relative hidden xl:block" data-speed-menu>
              <IconButton
                label={`Playback speed ${rate}×`}
                active={rate !== 1}
                onClick={() => setShowSpeed((open) => !open)}
              >
                <span className="text-[11px] font-semibold">{rate}×</span>
              </IconButton>
              {showSpeed && (
                <div className="animate-rise absolute bottom-11 right-0 w-28 overflow-hidden rounded-[10px] border border-line bg-surface-2 py-1 shadow-[0_18px_40px_-12px_rgba(0,0,0,.8)]">
                  {SPEEDS.map((speed) => (
                    <button
                      key={speed}
                      type="button"
                      onClick={() => {
                        setRate(speed);
                        setShowSpeed(false);
                      }}
                      className={`block w-full px-3 py-1.5 text-left text-[12.5px] transition-colors hover:bg-surface-3 ${
                        speed === rate ? 'text-accent' : 'text-ink-0'
                      }`}
                    >
                      {speed}×
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="ml-1 hidden items-center gap-1.5 sm:flex">
              <IconButton label={muted ? 'Unmute' : 'Mute'} onClick={toggleMute}>
                <Icon name={muted || volume === 0 ? 'volume-mute' : 'volume'} size={17} />
              </IconButton>
              <Slider
                className="w-16 xl:w-20"
                value={muted ? 0 : volume}
                max={1}
                label="Volume"
                ariaText={`${Math.round((muted ? 0 : volume) * 100)} percent`}
                onChange={setVolume}
              />
            </div>
            <IconButton
              label="Clear queue"
              onClick={clearQueue}
              disabled={queue.length === 0}
              className="hidden xl:grid"
            >
              <Icon name="trash" size={16} />
            </IconButton>
          </div>
        </div>

        {/* ── Mobile mini-player ──────────────────────────────────────── */}
        <div className="flex h-16 items-center gap-2 px-2 lg:hidden">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 rounded-[10px] p-1 text-left transition-colors active:bg-surface-2"
            onClick={() => setFullPlayerOpen(true)}
            aria-label={track ? `Expand player: ${track.title}` : 'Expand player'}
          >
            {track ? (
              <img
                src={track.artwork.small || '/default-artwork.svg'}
                alt=""
                width={44}
                height={44}
                className="h-11 w-11 shrink-0 rounded-[8px] object-cover"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = '/default-artwork.svg';
                }}
              />
            ) : (
              <div className="h-11 w-11 shrink-0 rounded-[8px] bg-surface-3" />
            )}
            <div className="min-w-0">
              <p className="line-clamp-1 text-[13px] font-medium">
                {track?.title ?? 'Nothing playing'}
              </p>
              <p className="line-clamp-1 text-[11.5px] text-ink-1">
                {track?.artist.username ?? 'Pick a track'}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setShowQueue(true)}
            aria-label="Open queue"
            className="icon-btn h-10 w-10 shrink-0"
          >
            <Icon name="queue" size={18} />
          </button>
          <button
            type="button"
            onClick={toggle}
            disabled={!track}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ink-0 text-surface-0 transition active:scale-95 disabled:opacity-40"
          >
            {isBuffering ? (
              <Icon name="spinner" size={16} className="spin" />
            ) : (
              <Icon name={isPlaying ? 'pause' : 'play'} size={16} />
            )}
          </button>
          <button
            type="button"
            onClick={() => next()}
            disabled={!track}
            aria-label="Next track"
            className="icon-btn h-10 w-10 shrink-0 text-ink-0"
          >
            <Icon name="next" size={16} />
          </button>
        </div>

        {error && (
          <div className="pointer-events-none absolute inset-x-0 -top-11 flex justify-center px-4">
            <p className="pointer-events-auto max-w-[92vw] truncate rounded-full border border-line bg-surface-2 px-3.5 py-1.5 text-[12px] text-ink-1 shadow-lg">
              {error}
            </p>
          </div>
        )}
      </div>

      {showQueue && (
        <QueuePanel
          onClose={() => setShowQueue(false)}
          originLabel={originLabel}
          originHref={originHref}
        />
      )}
      {showLyrics && track && (
        <LyricsPanel track={track} onClose={() => setShowLyrics(false)} />
      )}
      {fullPlayerOpen && track && <FullPlayer onClose={() => setFullPlayerOpen(false)} />}
    </>
  );
}
