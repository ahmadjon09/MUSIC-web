import { t } from '../../lib/i18n';
import { ChevronDown, Ellipsis, Gauge, ListMusic, ListPlus, Mic2, Share2, SkipForward } from 'lucide-react';
import { Link } from 'react-router';
import { artistPath } from '../../lib/nav';
import { Aura } from '../../ui/Aura';
import { Artwork } from '../../ui/Artwork';
import { useArtworkAura } from '../../ui/aura';
import { IconButton } from '../../ui/Button';
import { LikeButton } from '../../ui/LikeButton';
import { EmptyState } from '../../ui/States';
import { Equalizer } from '../../ui/TrackRow';
import { Transport } from '../../player/Controls';
import { seekTo, useCurrentTrack, usePosition } from '../../player/hooks';
import { Scrubber } from '../../player/Scrubber';
import { generateArtworkDataUrl } from '../../lib/artwork';
import { ownImage } from '../../lib/sanitize';
import { usePlayer } from '../../stores/player';
import { useModals } from '../useModals';

function Seek({ title }: { title: string }) {
  const { position, duration, buffered } = usePosition();
  return <Scrubber value={position} max={duration} buffered={buffered} onSeek={seekTo} label={t("Seek in {v0}", { v0: title })} />;
}

/** The next song, one tap from the queue. */
function QueuePeek() {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const { open } = useModals();
  const next = queue[index + 1];
  if (!next) return null;
  return (
    <button
      type="button"
      onClick={() => open('queue')}
      className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface-2/60 p-2.5 text-left transition-colors hover:bg-surface-2"
    >
      <Artwork art={next.artwork} seed={next.id} sizes="40px" className="size-10 shrink-0 rounded-md" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-2">
          <SkipForward size={11} aria-hidden /> {t('Up next')}
        </span>
        <span className="mt-0.5 block truncate text-[13px] font-semibold leading-snug">{next.title}</span>
        <span className="block truncate text-[11.5px] text-ink-2">{next.artist.username}</span>
      </span>
      <ListMusic size={16} className="shrink-0 text-ink-2" aria-hidden />
    </button>
  );
}

/**
 * The full-screen player. Swipe down (on the header or the cover) or press Back to
 * collapse it: it is a history entry, so closing is just going back.
 */
export default function PlayerModal() {
  const { close, open, goTo } = useModals();
  const track = useCurrentTrack();
  const origin = usePlayer((s) => s.originLabel);
  const error = usePlayer((s) => s.error);
  const rate = usePlayer((s) => s.rate);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const autoplay = usePlayer((s) => s.autoplay);
  const extending = usePlayer((s) => s.extending);
  const aura = useArtworkAura(track?.artwork, track?.id ?? '');

  if (!track) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Header onClose={close} origin="" onMore={null} />
        <EmptyState title={t("Nothing playing")} body={t("Pick a song and it will show up here.")} />
      </div>
    );
  }

  const backdrop = ownImage(track.artwork.small) ?? ownImage(track.artwork.medium) ?? generateArtworkDataUrl(track.id);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* A tiny cover, blown up and blurred: the colour of the song, at almost no cost. */}
      <img src={backdrop} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-150 object-cover opacity-50 blur-3xl" />
      <Aura color={aura} seed={track.id} intensity={0.6} />
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-bg/20 via-bg/70 to-bg" />

      <Header onClose={close} origin={origin} onMore={() => open('track', track.id)} />

      <div className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-[calc(var(--sab)+16px)] pl-[calc(1.5rem+var(--sal))] pr-[calc(1.5rem+var(--sar))] md:flex-row md:items-center md:gap-10 md:overflow-hidden md:px-10 short:flex-row short:items-center short:gap-6">
        <div data-drag-handle className="grid min-h-0 flex-none touch-none place-items-center md:flex-[1.1] short:flex-1" style={{ touchAction: 'none' }}>
          <div className="relative w-full max-w-[min(100%,46dvh,440px)] md:max-w-[min(100%,440px)]">
            <div aria-hidden className="absolute -inset-4 rounded-[32px] bg-accent/15 blur-2xl" />
            <span
              aria-hidden
              className="vinyl left-[16%] top-[-4%] w-[90%]"
              data-spinning={isPlaying ? 'true' : 'false'}
              style={{ animationDelay: '-9s' }}
            />
            <button type="button" onClick={() => open('image', track.id)} aria-label={t("View cover full size")} className="relative z-10 aspect-square w-full overflow-hidden rounded-2xl shadow-3 ring-1 ring-white/10">
              <Artwork art={track.artwork} seed={track.id} priority sizes="(min-width: 768px) 460px, 86vw" className="size-full rounded-2xl" />
            </button>
          </div>
        </div>

        <div className="mx-auto flex w-full max-w-[460px] shrink-0 flex-col gap-2 md:flex-1 short:flex-1">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-accent-text">
                {isPlaying ? <Equalizer playing tone="accent" /> : <span className="size-1.5 rounded-full bg-ink-2" />}
                {isPlaying ? t('Playing') : t('Paused')}
                {track.genre && <span className="font-medium normal-case tracking-normal text-ink-2">· {track.genre}</span>}
              </div>
              <h2 className="truncate text-[22px] font-bold leading-tight">{track.title}</h2>
              <Link
                to={artistPath(track.artist)}
                onClick={(event) => {
                  event.preventDefault();
                  goTo(artistPath(track.artist));
                }}
                className="-my-2 inline-flex min-h-11 max-w-full items-center truncate text-[15px] text-ink-1 hover:text-ink-0"
              >
                <span className="truncate">{track.artist.username}</span>
              </Link>
            </div>
            <LikeButton track={track} size={26} className="-mr-2" />
          </div>

          {error && (
            <p role="status" className="rounded-lg bg-surface-2/80 px-3 py-2 text-[13px] leading-snug text-warn">
              {error}
            </p>
          )}

          <Seek title={track.title} />
          <Transport size="lg" />
          <QueuePeek />

          <div className="mt-0.5 flex items-center justify-between">
            <IconButton label={t("Playback speed, {v0}×", { v0: rate })} onClick={() => open('speed')} className={rate !== 1 ? 'text-accent-text' : ''}>
              <Gauge size={22} aria-hidden />
            </IconButton>
            <IconButton label={t("Lyrics")} onClick={() => open('lyrics')}>
              <Mic2 size={22} aria-hidden />
            </IconButton>
            <IconButton label={t("Add to a playlist")} onClick={() => open('add', track.id)}>
              <ListPlus size={22} aria-hidden />
            </IconButton>
            <IconButton label={t("Share")} onClick={() => open('share', track.id)}>
              <Share2 size={22} aria-hidden />
            </IconButton>
            <IconButton label={t("Queue")} onClick={() => open('queue')}>
              <ListMusic size={22} aria-hidden />
            </IconButton>
          </div>
          {(extending || autoplay) && (
            <p className="text-center text-[12px] text-ink-2" aria-live="polite">
              {extending ? t("Finding more music like this…") : t("Autoplay is on: the music keeps going.")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Header({ onClose, origin, onMore }: { onClose: () => void; origin: string; onMore: (() => void) | null }) {
  return (
    <header
      data-drag-handle
      className="relative flex min-h-14 shrink-0 touch-none items-center gap-1 px-2 pt-[var(--sat)] pl-[calc(0.5rem+var(--sal))] pr-[calc(0.5rem+var(--sar))]"
      style={{ touchAction: 'none' }}
    >
      <IconButton label={t("Collapse player")} onClick={onClose}>
        <ChevronDown size={28} aria-hidden />
      </IconButton>
      <div className="min-w-0 flex-1 text-center">
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-2">{t("Playing from")}</p>
        <p className="truncate text-[13px] font-semibold">{origin || 'Auralis'}</p>
      </div>
      {onMore ? (
        <IconButton label={t("More options")} onClick={onMore}>
          <Ellipsis size={24} aria-hidden />
        </IconButton>
      ) : (
        <span className="size-11" aria-hidden />
      )}
    </header>
  );
}
