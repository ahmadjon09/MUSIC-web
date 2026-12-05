import { t } from '../lib/i18n';
import { ChevronsUp } from 'lucide-react';
import { useRef } from 'react';
import { Artwork } from '../ui/Artwork';
import { useArtworkAura } from '../ui/aura';
import { Equalizer } from '../ui/TrackRow';
import { LikeButton } from '../ui/LikeButton';
import { useModals } from '../modals/useModals';
import { usePlayer } from '../stores/player';
import { PlayPauseButton } from './Controls';
import { useCurrentTrack, usePosition } from './hooks';

function ProgressLine() {
  const { position, duration } = usePosition();
  const ratio = duration > 0 ? Math.min(1, position / duration) : 0;
  return (
    <div aria-hidden className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full bg-surface-4">
      <div className="h-full w-full origin-left bg-accent" style={{ transform: `scaleX(${ratio})`, transition: 'transform 0.25s linear' }} />
    </div>
  );
}

/**
 * The player on a phone: a card docked above the tab bar. Tap it, or swipe it up, and
 * it opens into the full-screen player. It only exists while something is queued.
 */
export function MiniPlayer() {
  const track = useCurrentTrack();
  const error = usePlayer((state) => state.error);
  const { open } = useModals();
  const isPlaying = usePlayer((state) => state.isPlaying);
  const aura = useArtworkAura(track?.artwork, track?.id ?? '');
  const start = useRef<{ y: number; x: number } | null>(null);
  if (!track) return null;

  return (
    <div className="fixed inset-x-2 z-player md:hidden" style={{ bottom: 'calc(var(--tab-h) + var(--sab) + 8px)' }}>
      <div
        role="group"
        aria-label={t("Now playing")}
        className="glass-strong relative flex h-16 touch-pan-x items-center overflow-hidden rounded-2xl border border-line pr-1 shadow-3"
        onPointerDown={(event) => (start.current = { y: event.clientY, x: event.clientX })}
        onPointerUp={(event) => {
          const from = start.current;
          start.current = null;
          // A flick upwards that is mostly vertical opens the player, like dragging a sheet up.
          if (from && from.y - event.clientY > 36 && Math.abs(event.clientX - from.x) < 40) open('player');
        }}
        onPointerCancel={() => (start.current = null)}
      >
        <span aria-hidden className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(90% 160% at 0% 50%, rgb(${aura} / 0.24), transparent 68%)` }} />
        <button type="button" onClick={() => open('player')} data-testid="open-player" className="relative flex h-16 min-w-0 flex-1 items-center gap-3 pl-2 text-left">
          <span className="relative size-12 shrink-0">
            <Artwork art={track.artwork} seed={track.id} sizes="48px" priority className="size-12 rounded-lg shadow-1" />
            {isPlaying && (
              <span aria-hidden className="absolute inset-0 grid place-items-center rounded-lg bg-accent/90">
                <Equalizer playing />
              </span>
            )}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-semibold leading-snug">{track.title}</span>
            <span className={error ? 'block truncate text-[12.5px] leading-snug text-warn' : 'block truncate text-[12.5px] leading-snug text-ink-1'}>
              {error ?? track.artist.username}
            </span>
            <span className="sr-only">{t(", open player")}</span>
          </span>
        </button>
        <LikeButton track={track} />
        <PlayPauseButton size="sm" />
        <span aria-hidden className="grid size-7 shrink-0 place-items-center text-ink-2">
          <ChevronsUp size={18} />
        </span>
        <ProgressLine />
      </div>
    </div>
  );
}
