import { t } from '../../lib/i18n';
import { ArrowUpToLine, Trash2, X } from 'lucide-react';
import { formatLongDuration } from '../../lib/format';
import { usePlayer } from '../../stores/player';
import { Artwork } from '../../ui/Artwork';
import { Button, IconButton } from '../../ui/Button';
import { EmptyState } from '../../ui/States';
import { Switch } from '../../ui/Switch';
import { Equalizer } from '../../ui/TrackRow';
import { ModalBody, ModalHeader } from '../ModalRoute';
import { useModals } from '../useModals';
import type { Track } from '../../lib/types';

function Row({ track, index, current, playing, upcoming }: { track: Track; index: number; current: boolean; playing: boolean; upcoming: boolean }) {
  const playIndex = usePlayer((s) => s.playIndex);
  const moveInQueue = usePlayer((s) => s.moveInQueue);
  const removeFromQueue = usePlayer((s) => s.removeFromQueue);
  const queueIndex = usePlayer((s) => s.index);
  return (
    // Rows far off screen are not laid out or painted until they scroll near.
    <li className="flex h-16 items-center gap-1 [contain-intrinsic-size:auto_64px] [content-visibility:auto]">
      <button type="button" onClick={() => playIndex(index)} data-testid="queue-row" className="flex h-16 min-w-0 flex-1 items-center gap-3 rounded-md pl-1 text-left">
        <span className="relative size-12 shrink-0">
          <Artwork art={track.artwork} seed={track.id} sizes="48px" className="size-12" />
          {current && (
            <span className="absolute inset-0 grid place-items-center rounded-md bg-accent/90">
              <Equalizer playing={playing} />
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className={current ? 'block truncate text-[15px] font-semibold leading-snug text-accent-text' : 'block truncate text-[15px] font-medium leading-snug'}>{track.title}</span>
          <span className="block truncate text-[13px] leading-snug text-ink-1">{track.artist.username}</span>
          <span className="sr-only">{t(", play")}</span>
        </span>
      </button>
      {upcoming && index > queueIndex + 1 && (
        <IconButton label={t("Play {v0} next", { v0: track.title })} onClick={() => moveInQueue(index, queueIndex + 1)}>
          <ArrowUpToLine size={20} aria-hidden />
        </IconButton>
      )}
      {upcoming && (
        <IconButton label={t("Remove {v0} from the queue", { v0: track.title })} onClick={() => removeFromQueue(index)}>
          <X size={20} aria-hidden />
        </IconButton>
      )}
    </li>
  );
}

/** What is playing and what comes next, with autoplay's switch and a way to clear it. */
export default function QueueModal() {
  const { close } = useModals();
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const autoplay = usePlayer((s) => s.autoplay);
  const extending = usePlayer((s) => s.extending);
  const setAutoplay = usePlayer((s) => s.setAutoplay);
  const clearQueue = usePlayer((s) => s.clearQueue);
  const origin = usePlayer((s) => s.originLabel);
  const current = queue[index];
  const upcoming = queue.slice(index + 1);
  const remainingMs = upcoming.reduce((sum, t) => sum + t.duration_ms, 0);

  return (
    <>
      <ModalHeader
        title={t("Queue")}
        onClose={close}
        trailing={
          queue.length > 0 ? (
            <IconButton label={t("Clear queue")} onClick={() => { clearQueue(); close(); }}>
              <Trash2 size={20} aria-hidden />
            </IconButton>
          ) : undefined
        }
      />
      {!current ? (
        <EmptyState title={t("Your queue is empty")} body={t("Play something and what comes next shows up here.")} action={<Button onClick={close}>{t("Close")}</Button>} />
      ) : (
        <ModalBody className="px-3">
          <section aria-labelledby="queue-now">
            <h3 id="queue-now" className="px-1 pb-1 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-2">
              {t("Now playing")}{origin ? ` · ${origin}` : ''}
            </h3>
            <ul>
              <Row track={current} index={index} current playing={isPlaying} upcoming={false} />
            </ul>
          </section>

          <section aria-labelledby="queue-next" className="mt-3">
            <h3 id="queue-next" className="px-1 pb-1 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-2">
              {t("Next up")}{upcoming.length > 0 ? ` · ${t("{count} tracks", { count: upcoming.length })} · ${formatLongDuration(remainingMs)}` : ''}
            </h3>
            {upcoming.length === 0 ? (
              <p className="px-1 py-3 text-[14px] leading-relaxed text-ink-2">{autoplay ? (extending ? t("Finding more music like this…") : t("Nothing queued. Autoplay will find more when this ends.")) : t("Nothing queued. Playback stops when this track ends.")}</p>
            ) : (
              <ul>
                {upcoming.map((track, i) => (
                  <Row key={`${track.id}-${index + 1 + i}`} track={track} index={index + 1 + i} current={false} playing={false} upcoming />
                ))}
              </ul>
            )}
          </section>

          <div className="mt-4 flex items-center gap-3 rounded-xl bg-surface-2 py-1 pl-4 pr-2">
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-medium">{t("Autoplay")}</p>
              <p className="text-[13px] leading-snug text-ink-2">{t("Keep playing similar music when the queue ends.")}</p>
            </div>
            <Switch checked={autoplay} onChange={setAutoplay} label={t("Autoplay")} />
          </div>
        </ModalBody>
      )}
    </>
  );
}
