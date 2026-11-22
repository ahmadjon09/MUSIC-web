import { t } from '../lib/i18n';
import { LoaderCircle, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from 'lucide-react';
import { cn } from '../lib/cn';
import { IconButton } from '../ui/Button';
import { usePlayer } from '../stores/player';

/** The play / pause button, with the buffering spinner in its place while it waits. */
export function PlayPauseButton({ size = 'lg', className }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const isPlaying = usePlayer((s) => s.isPlaying);
  const buffering = usePlayer((s) => s.isBuffering && s.isPlaying);
  const toggle = usePlayer((s) => s.toggle);
  const dimension = size === 'lg' ? 'size-16' : size === 'md' ? 'size-12' : 'size-11';
  const icon = size === 'lg' ? 28 : size === 'md' ? 24 : 22;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isPlaying ? t("Pause") : t("Play")}
      className={cn(
        'grid shrink-0 place-items-center rounded-full bg-accent text-accent-ink shadow-2 transition-transform duration-150 active:scale-90',
        dimension,
        className,
      )}
    >
      {buffering ? (
        <LoaderCircle size={icon} className="animate-spin" aria-hidden />
      ) : isPlaying ? (
        <Pause size={icon} fill="currentColor" aria-hidden />
      ) : (
        <Play size={icon} fill="currentColor" className="ml-0.5" aria-hidden />
      )}
    </button>
  );
}

/** Previous, play / pause, next, with shuffle and repeat either side. */
export function Transport({ size = 'lg', extras = true }: { size?: 'sm' | 'md' | 'lg'; extras?: boolean }) {
  const shuffle = usePlayer((s) => s.shuffle);
  const repeat = usePlayer((s) => s.repeat);
  const previous = usePlayer((s) => s.previous);
  const next = usePlayer((s) => s.next);
  const toggleShuffle = usePlayer((s) => s.toggleShuffle);
  const cycleRepeat = usePlayer((s) => s.cycleRepeat);
  const icon = size === 'lg' ? 28 : 22;
  return (
    <div className="flex items-center justify-between gap-1">
      {extras && (
        <IconButton label={shuffle ? t("Shuffle on") : t("Shuffle off")} pressed={shuffle} onClick={toggleShuffle} className={shuffle ? 'text-accent-text' : ''}>
          <Shuffle size={22} aria-hidden />
        </IconButton>
      )}
      <IconButton label={t("Previous track")} onClick={previous}>
        <SkipBack size={icon} fill="currentColor" aria-hidden />
      </IconButton>
      <PlayPauseButton size={size} />
      <IconButton label={t("Next track")} onClick={() => next()}>
        <SkipForward size={icon} fill="currentColor" aria-hidden />
      </IconButton>
      {extras && (
        <IconButton
          label={repeat === 'off' ? t("Repeat off") : repeat === 'all' ? t("Repeat all") : t("Repeat one")}
          pressed={repeat !== 'off'}
          onClick={cycleRepeat}
          className={repeat !== 'off' ? 'text-accent-text' : ''}
        >
          {repeat === 'one' ? <Repeat1 size={22} aria-hidden /> : <Repeat size={22} aria-hidden />}
        </IconButton>
      )}
    </div>
  );
}
