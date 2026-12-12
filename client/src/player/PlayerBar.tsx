import { t } from '../lib/i18n';
import type { CSSProperties } from 'react';
import { ChevronsUp, ListMusic, Mic2, Volume2, VolumeX } from 'lucide-react';
import { Link } from 'react-router';
import { trackPath } from '../lib/nav';
import { cn } from '../lib/cn';
import { IconButton } from '../ui/Button';
import { Artwork } from '../ui/Artwork';
import { useArtworkAura } from '../ui/aura';
import { LikeButton } from '../ui/LikeButton';
import { PingBadge } from '../ui/PingBadge';
import { useModals } from '../modals/useModals';
import { usePlayer } from '../stores/player';
import { Transport } from './Controls';
import { useCurrentTrack, usePosition, seekTo } from './hooks';
import { Scrubber } from './Scrubber';

function Seek({ title }: { title: string }) {
  const { position, duration, buffered } = usePosition();
  return <Scrubber value={position} max={duration} buffered={buffered} onSeek={seekTo} label={t('Seek in {v0}', { v0: title })} times={false} className="-mt-2" />;
}

/** The player on a tablet or desktop: a bar across the bottom of the window. */
export function PlayerBar() {
  const track = useCurrentTrack();
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);
  const setVolume = usePlayer((s) => s.setVolume);
  const toggleMute = usePlayer((s) => s.toggleMute);
  const error = usePlayer((s) => s.error);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const { position, duration } = usePosition();
  const played = duration > 0 ? Math.min(1, position / duration) : 0;
  const aura = useArtworkAura(track?.artwork, track?.id ?? '');
  const { open } = useModals();
  if (!track) return null;

  return (
    <div
      role="group"
      aria-label={t('Now playing')}
      className="playerbar glass-strong relative hidden h-[var(--bar-h)] items-center gap-4 border-t border-line px-4 md:grid md:grid-cols-[minmax(0,34fr)_minmax(0,38fr)_minmax(0,28fr)]"
      style={{ paddingBottom: 'var(--sab)', '--played': played, '--aura': aura } as CSSProperties}
    >
      <div className="flex min-w-0 items-center gap-3 pt-1">
        <button type="button" onClick={() => open('player')} aria-label={t('Open full-screen player')} className="group relative shrink-0 overflow-hidden rounded-lg shadow-2">
          <Artwork art={track.artwork} seed={track.id} sizes="56px" className="size-14 shrink-0 rounded-lg" />
          <span aria-hidden className="absolute inset-0 grid place-items-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
            <ChevronsUp size={20} className="text-white" />
          </span>
          {isPlaying && <span aria-hidden className="absolute bottom-1 left-1 h-1 w-1 animate-pulse rounded-full bg-accent ring-2 ring-black/30" />}
        </button>
        <Link to={trackPath(track)} className="flex min-h-11 min-w-0 flex-col justify-center rounded-md hover:underline">
          <span className="block truncate text-[14px] font-semibold leading-snug">{track.title}</span>
          <span className={cn('block truncate text-[12.5px] leading-snug', error ? 'text-warn' : 'text-ink-1')}>{error ?? track.artist.username}</span>
        </Link>
        <LikeButton track={track} />
      </div>

      <div className="mx-auto w-full min-w-0 max-w-[560px] pt-1">
        <Transport size="md" />
        <Seek title={track.title} />
      </div>

      <div className="flex items-center justify-end gap-0.5">
        <PingBadge className="mr-1 max-sm:hidden" />
        <IconButton label={t('Lyrics')} onClick={() => open('lyrics')}>
          <Mic2 size={19} aria-hidden />
        </IconButton>
        <IconButton label={t('Queue')} onClick={() => open('queue')}>
          <ListMusic size={19} aria-hidden />
        </IconButton>
        <IconButton label={muted || volume === 0 ? t('Unmute') : t('Mute')} onClick={toggleMute} className="max-lg:hidden">
          {muted || volume === 0 ? <VolumeX size={19} aria-hidden /> : <Volume2 size={19} aria-hidden />}
        </IconButton>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          onChange={(event) => setVolume(Number(event.target.value))}
          aria-label={t('Volume')}
          className="slider hidden h-11 w-20 xl:block"
          style={{ '--fill': muted ? 0 : volume } as CSSProperties}
        />
        <IconButton label={t('Open full-screen player')} onClick={() => open('player')} tone="solid" className="ml-1">
          <ChevronsUp size={19} aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}
