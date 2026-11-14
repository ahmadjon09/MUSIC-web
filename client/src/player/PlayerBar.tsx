import { ListMusic, Maximize2, Mic2, Volume2, VolumeX } from 'lucide-react';
import { Link } from 'react-router';
import { artistPath, trackPath } from '../lib/nav';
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
  return <Scrubber value={position} max={duration} buffered={buffered} onSeek={seekTo} label={`Seek in ${title}`} />;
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
    <div role="group" aria-label="Now playing" className="hidden h-[var(--bar-h)] items-center gap-4 border-t border-line bg-surface-1 px-4 md:grid md:grid-cols-[minmax(0,1fr)_minmax(280px,560px)_minmax(0,1fr)]" style={{ paddingBottom: 'var(--sab)' }}>
      <div className="flex min-w-0 items-center gap-3">
        <Artwork art={track.artwork} seed={track.id} sizes="56px" className="size-14 shrink-0 rounded-md" />
        <div className="min-w-0">
          <Link to={trackPath(track)} className="block truncate text-[14px] font-semibold leading-snug hover:underline">
            {track.title}
          </Link>
          <Link to={artistPath(track.artist)} className="block truncate text-[13px] leading-snug text-ink-1 hover:text-ink-0">
            {error ?? track.artist.username}
          </Link>
        </div>
        <LikeButton track={track} />
      </div>

      <div className="min-w-0">
        <Transport size="md" />
        <Seek title={track.title} />
      </div>

      <div className="flex items-center justify-end gap-1">
        <IconButton label="Lyrics" onClick={() => open('lyrics')}>
          <Mic2 size={20} aria-hidden />
        </IconButton>
        <IconButton label="Queue" onClick={() => open('queue')}>
          <ListMusic size={20} aria-hidden />
        </IconButton>
        <IconButton label={muted || volume === 0 ? 'Unmute' : 'Mute'} onClick={toggleMute}>
          {muted || volume === 0 ? <VolumeX size={20} aria-hidden /> : <Volume2 size={20} aria-hidden />}
        </IconButton>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          onChange={(event) => setVolume(Number(event.target.value))}
          aria-label="Volume"
          className="hidden h-11 w-24 cursor-pointer accent-[var(--c-accent)] lg:block"
        />
        <IconButton label="Open full-screen player" onClick={() => open('player')}>
          <Maximize2 size={20} aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}
