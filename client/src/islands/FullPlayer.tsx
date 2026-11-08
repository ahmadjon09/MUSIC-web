/**
 * Mobile full-screen player: artwork-first, dynamic accent extracted from the
 * cover, swipe-down to dismiss, and the same controls as the bar.
 */

import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { LyricsPanel } from './LyricsPanel';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

export function FullPlayer({ onClose }: { onClose: () => void }) {
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const isBuffering = usePlayer((state) => state.isBuffering);
  const currentTime = usePlayer((state) => state.currentTime);
  const duration = usePlayer((state) => state.duration);
  const repeat = usePlayer((state) => state.repeat);
  const shuffle = usePlayer((state) => state.shuffle);
  const rate = usePlayer((state) => state.rate);
  const toggle = usePlayer((state) => state.toggle);
  const next = usePlayer((state) => state.next);
  const previous = usePlayer((state) => state.previous);
  const seek = usePlayer((state) => state.seek);
  const cycleRepeat = usePlayer((state) => state.cycleRepeat);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const setRate = usePlayer((state) => state.setRate);

  const track = queue[index] ?? null;
  const liked = useLibrary((state) => (track ? Boolean(state.liked[track.id]) : false));
  const toggleLike = useLibrary((state) => state.toggleLike);

  const [showLyrics, setShowLyrics] = useState(false);
  const [showSpeed, setShowSpeed] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragStart = useRef<{ y: number; t: number } | null>(null);

  // Extract the artwork's dominant colour for the wash. Cheap canvas sample of
  // a 20x20 downscale — no library, no worker.
  useEffect(() => {
    const url = track?.artwork.medium ?? track?.artwork.large;
    if (!url) return;
    let cancelled = false;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.src = url;
    image.onload = () => {
      if (cancelled) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 20;
        canvas.height = 20;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return;
        context.drawImage(image, 0, 0, 20, 20);
        const { data } = context.getImageData(0, 0, 20, 20);
        let r = 0;
        let g = 0;
        let b = 0;
        let weight = 0;
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3]! / 255;
          // Weight by saturation and mid-luminance: greys drag the accent to mud.
          const lum = (data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114) / 255;
          const sat = (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) - Math.min(data[i]!, data[i + 1]!, data[i + 2]!)) / 255;
          const w = alpha * (0.25 + sat) * (1 - Math.abs(lum - 0.55));
          r += data[i]! * w;
          g += data[i + 1]! * w;
          b += data[i + 2]! * w;
          weight += w;
        }
        if (weight < 0.5) return;
        const boost = (value: number) => Math.round(Math.min(255, Math.max(48, value / weight)));
        document.documentElement.style.setProperty('--dyn', `${boost(r)} ${boost(g)} ${boost(b)}`);
      } catch {
        /* tainted canvas (no CORS on the CDN) — keep the brand accent */
      }
    };
    return () => {
      cancelled = true;
      image.onload = null;
    };
  }, [track?.id]);

  // Escape closes; the body must not scroll behind the overlay.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !showLyrics) onClose();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose, showLyrics]);

  if (!track) return null;

  const durationForUi = duration || track.duration_ms / 1000;
  const progress = durationForUi > 0 ? Math.min(1, currentTime / durationForUi) : 0;

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse') return;
    dragStart.current = { y: event.clientY, t: Date.now() };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragStart.current) return;
    const delta = event.clientY - dragStart.current.y;
    if (delta > 0) setDragY(delta);
  }

  function handlePointerUp() {
    const start = dragStart.current;
    dragStart.current = null;
    if (!start) return;
    const velocity = dragY / Math.max(1, Date.now() - start.t);
    if (dragY > 120 || velocity > 0.5) onClose();
    else setDragY(0);
  }

  return (
    <div
      className="fixed inset-0 z-[var(--z-fullplayer)] flex flex-col overflow-y-auto"
      style={{
        transform: `translateY(${dragY}px)`,
        transition: dragStart.current ? 'none' : 'transform 320ms var(--ease-out-quint)',
        background: 'var(--color-surface-0)',
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <div className="dyn-wash pointer-events-none absolute inset-x-0 top-0 h-[46vh]" aria-hidden="true" />

      <div className="relative flex h-full flex-col px-5 pb-[max(20px,env(safe-area-inset-bottom))] pt-[max(12px,env(safe-area-inset-top))]">
        <header className="flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            aria-label="Minimise player"
            className="grid h-10 w-10 place-items-center rounded-full text-ink-1 hover:bg-white/5 hover:text-ink-0"
          >
            <Icon name="chevron-down" size={22} />
          </button>
          <div className="min-w-0 text-center">
            <p className="text-[10.5px] uppercase tracking-[0.14em] text-ink-2">Playing from</p>
            <p className="line-clamp-1 text-[12px] text-ink-1">{usePlayer.getState().originLabel || 'Auralis'}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowLyrics(true)}
            aria-label="Show lyrics"
            className="grid h-10 w-10 place-items-center rounded-full text-ink-1 hover:bg-white/5 hover:text-ink-0"
          >
            <Icon name="lyrics" size={19} />
          </button>
        </header>

        <div className="flex flex-1 items-center justify-center py-4">
          <div className="relative aspect-square w-full max-w-[min(78vw,420px)] overflow-hidden rounded-[18px] shadow-[0_30px_80px_-30px_rgba(0,0,0,.9)]">
            <img
              src={track.artwork.large || track.artwork.medium || '/default-artwork.svg'}
              alt={`${track.title} artwork`}
              className="h-full w-full object-cover"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/default-artwork.svg';
              }}
            />
          </div>
        </div>

        <div className="mb-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="line-clamp-2 text-[22px] font-semibold leading-tight tracking-[-0.02em]">{track.title}</h1>
              <a
                href={`/artist/${track.artist.id}-${track.artist.permalink || 'artist'}`}
                className="mt-1 line-clamp-1 text-[14px] text-ink-1 hover:text-ink-0"
              >
                {track.artist.username}
              </a>
            </div>
            <button
              type="button"
              onClick={() => toggleLike(track)}
              aria-pressed={liked}
              aria-label={liked ? 'Unlike' : 'Like'}
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition ${liked ? 'text-accent' : 'text-ink-2'}`}
            >
              <Icon name={liked ? 'heart-filled' : 'heart'} size={22} />
            </button>
          </div>
        </div>

        <div className="mb-5">
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.round(durationForUi))}
            step={1}
            value={Math.round(currentTime)}
            onChange={(event) => seek(Number(event.target.value))}
            aria-label="Seek"
            aria-valuetext={`${formatDuration(currentTime * 1000)} of ${formatDuration(durationForUi * 1000)}`}
            className="h-1 w-full cursor-pointer appearance-none rounded-full bg-surface-4 accent-[var(--color-accent)]
              [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none
              [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-ink-0"
            style={{ background: `linear-gradient(to right, var(--color-accent) ${progress * 100}%, var(--color-surface-4) ${progress * 100}%)` }}
          />
          <div className="mt-1.5 flex justify-between text-[11px] text-ink-2 nums">
            <span>{formatDuration(currentTime * 1000)}</span>
            <span>{formatDuration(durationForUi * 1000)}</span>
          </div>
        </div>

        <div className="mb-4 flex items-center justify-between">
          <button
            type="button"
            onClick={toggleShuffle}
            aria-pressed={shuffle}
            aria-label="Shuffle"
            className={`grid h-11 w-11 place-items-center rounded-full ${shuffle ? 'text-accent' : 'text-ink-2'}`}
          >
            <Icon name="shuffle" size={20} />
          </button>
          <button type="button" onClick={previous} aria-label="Previous track" className="grid h-12 w-12 place-items-center rounded-full text-ink-0">
            <Icon name="prev" size={26} />
          </button>
          <button
            type="button"
            onClick={toggle}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="grid h-16 w-16 place-items-center rounded-full bg-ink-0 text-surface-0 shadow-lg transition active:scale-95"
          >
            {isBuffering ? <Icon name="spinner" size={24} className="spin" /> : <Icon name={isPlaying ? 'pause' : 'play'} size={24} />}
          </button>
          <button type="button" onClick={() => next()} aria-label="Next track" className="grid h-12 w-12 place-items-center rounded-full text-ink-0">
            <Icon name="next" size={26} />
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowSpeed((open) => !open)}
              aria-label={`Playback speed ${rate}x`}
              className={`grid h-11 w-11 place-items-center rounded-full text-[12px] font-semibold ${rate !== 1 ? 'text-accent' : 'text-ink-2'}`}
            >
              {rate}×
            </button>
            {showSpeed && (
              <div className="absolute bottom-12 right-0 w-24 overflow-hidden rounded-[10px] border border-line bg-surface-2 py-1">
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
        </div>

        <div className="flex items-center justify-center gap-6 pb-1">
          <button
            type="button"
            onClick={cycleRepeat}
            aria-label={`Repeat ${repeat}`}
            aria-pressed={repeat !== 'off'}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] ${repeat !== 'off' ? 'text-accent' : 'text-ink-2'}`}
          >
            <Icon name={repeat === 'one' ? 'repeat-one' : 'repeat'} size={16} />
            {repeat === 'off' ? 'Repeat off' : repeat === 'all' ? 'Repeat all' : 'Repeat one'}
          </button>
          <a
            href={`/track/${track.id}`}
            className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] text-ink-2 hover:text-ink-0"
          >
            <Icon name="info" size={15} /> Track info
          </a>
        </div>
      </div>

      {showLyrics && <LyricsPanel elevated track={track} onClose={() => setShowLyrics(false)} />}
    </div>
  );
}
