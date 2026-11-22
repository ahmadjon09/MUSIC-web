import { t } from '../lib/i18n';
import { ListMusic, Maximize2, Mic2, Volume2, VolumeX } from 'lucide-react';
import { Link } from 'react-router';
import { trackPath } from '../lib/nav';
import { IconButton } from '../ui/Button';
import { Artwork } from '../ui/Artwork';
import { LikeButton } from '../ui/LikeButton';
import { useModals } from '../modals/useModals';
import { usePlayer } from '../stores/player';
import { Transport } from './Controls';
import { useCurrentTrack, usePosition, seekTo } from './hooks';
import { Scrubber } from './Scrubber';

function Seek({ title }: { title: string }) {
  const { position, duration, buffered } = usePosition();
  return <Scrubber value={position} max={duration} buffered={buffered} onSeek={seekTo} label={t("Seek in {v0}", { v0: title })} />;
}

/** The player on a tablet or desktop: a bar across the bottom of the window. */
export function PlayerBar() {
  const track = useCurrentTrack();
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);
  const setVolume = usePlayer((s) => s.setVolume);
  const toggleMute = usePlayer((s) => s.toggleMute);
  const error = usePlayer((s) => s.error);
  const { open } = useModals();
  if (!track) return null;

  return (
    <div role="group" aria-label={t("Now playing")} className="hidden h-[var(--bar-h)] items-center gap-4 border-t border-line bg-surface-1 px-4 md:grid md:grid-cols-[minmax(0,34fr)_minmax(0,38fr)_minmax(0,28fr)]" style={{ paddingBottom: 'var(--sab)' }}>
      {/*
        Three columns that share the width in proportion. They used to be 1fr / 280-560px / 1fr,
        and a track with a maximum is sized before the fractions get anything: the middle took
        560px at every width and left the title 0px on a tablet. The cap is on the content below.
      */}
      <div className="flex min-w-0 items-center gap-3">
        <Artwork art={track.artwork} seed={track.id} sizes="56px" className="size-14 shrink-0 rounded-md" />
        {/* One link for both lines: two stacked text links would each be about 19px tall. */}
        <Link to={trackPath(track)} className="block min-h-11 min-w-0 rounded-md py-1.5 hover:underline">
          <span className="block truncate text-[14px] font-semibold leading-snug">{track.title}</span>
          <span className="block truncate text-[13px] leading-snug text-ink-1">{error ?? track.artist.username}</span>
        </Link>
        <LikeButton track={track} />
      </div>

      <div className="mx-auto w-full min-w-0 max-w-[560px]">
        <Transport size="md" />
        <Seek title={track.title} />
      </div>

      <div className="flex items-center justify-end gap-1">
        <IconButton label={t("Lyrics")} onClick={() => open('lyrics')}>
          <Mic2 size={20} aria-hidden />
        </IconButton>
        <IconButton label={t("Queue")} onClick={() => open('queue')}>
          <ListMusic size={20} aria-hidden />
        </IconButton>
        <IconButton label={muted || volume === 0 ? t("Unmute") : t("Mute")} onClick={toggleMute} className="max-lg:hidden">
          {muted || volume === 0 ? <VolumeX size={20} aria-hidden /> : <Volume2 size={20} aria-hidden />}
        </IconButton>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          onChange={(event) => setVolume(Number(event.target.value))}
          aria-label={t("Volume")}
          className="hidden h-11 w-24 cursor-pointer accent-[var(--c-accent)] xl:block"
        />
        <IconButton label={t("Open full-screen player")} onClick={() => open('player')}>
          <Maximize2 size={20} aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}
