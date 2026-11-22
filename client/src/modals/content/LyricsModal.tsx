import { t } from '../../lib/i18n';
import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { useLyrics } from '../../data/queries';
import { seekTo, useCurrentTrack } from '../../player/hooks';
import { useReducedMotion } from '../../ui/hooks';
import { IconButton } from '../../ui/Button';
import { EmptyState } from '../../ui/States';
import { Spinner } from '../../ui/Spinner';
import { usePlayer } from '../../stores/player';
import { useModals } from '../useModals';

/** Index of the line being sung: the last one that has started. -1 before the first. */
export function activeLine(times: readonly (number | null)[], position: number): number {
  let low = 0;
  let high = times.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const t = times[mid];
    if (t !== null && t !== undefined && t <= position + 0.15) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** Lyrics, scrolling with the song when they are timed. Tap a line to jump to it. */
export default function LyricsModal() {
  const { close } = useModals();
  const track = useCurrentTrack();
  const lyrics = useLyrics(track?.id);
  const position = usePlayer((s) => s.currentTime);
  const reduced = useReducedMotion();
  const lines = lyrics.data?.lines ?? [];
  const synced = lyrics.data?.type === 'synced' && lines.length > 0;
  const index = useMemo(() => (synced ? activeLine(lines.map((l) => l.t), position) : -1), [synced, lines, position]);

  const container = useRef<HTMLDivElement>(null);
  const userScrolledAt = useRef(0);
  useEffect(() => {
    if (index < 0 || Date.now() - userScrolledAt.current < 3500) return; // do not fight a listener who is reading ahead
    container.current?.querySelector<HTMLElement>(`[data-line="${index}"]`)?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  }, [index, reduced]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header data-drag-handle className="flex min-h-14 flex-none touch-none items-center gap-1 px-2 pt-[var(--sat)]" style={{ touchAction: 'none' }}>
        <IconButton label={t("Close lyrics")} onClick={close}>
          <ChevronDown size={28} aria-hidden />
        </IconButton>
        <div className="min-w-0 flex-1 text-center">
          <p className="truncate text-[14px] font-semibold">{track?.title ?? t("Lyrics")}</p>
          <p className="truncate text-[12px] text-ink-2">{track?.artist.username}</p>
        </div>
        <span className="size-11" aria-hidden />
      </header>

      {!track ? (
        <EmptyState title={t("Nothing playing")} body={t("Play a song to see its lyrics.")} />
      ) : lyrics.isPending ? (
        <div className="grid flex-1 place-items-center"><Spinner /></div>
      ) : lyrics.isError || lyrics.data?.type === 'none' ? (
        <EmptyState title={t("No lyrics for this one")} body={t("We couldn't find lyrics for this song.")} />
      ) : lyrics.data?.instrumental ? (
        <EmptyState title={t("Instrumental")} body={t("This one has no words. Just listen.")} />
      ) : (
        <div
          ref={container}
          data-scroll
          onWheel={() => (userScrolledAt.current = Date.now())}
          onTouchMove={() => (userScrolledAt.current = Date.now())}
          className="scroller selectable min-h-0 flex-1 px-6 pb-[calc(var(--sab)+40vh)] pt-6"
        >
          {synced ? (
            <ol className="mx-auto max-w-xl space-y-2">
              {lines.map((line, i) => (
                <li key={i} data-line={i}>
                  <button
                    type="button"
                    disabled={line.t === null}
                    onClick={() => line.t !== null && seekTo(line.t)}
                    aria-current={i === index ? 'true' : undefined}
                    className={`block min-h-11 w-full rounded-lg px-2 py-1 text-left text-[26px] font-bold leading-tight transition-[opacity,color] duration-300 ${i === index ? 'text-ink-0' : i < index ? 'text-ink-2/70' : 'text-ink-2'}`}
                  >
                    {line.text || '♪'}
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mx-auto max-w-xl whitespace-pre-line text-[20px] font-semibold leading-relaxed text-ink-1">{lyrics.data?.plain ?? lines.map((l) => l.text).join('\n')}</p>
          )}
        </div>
      )}
    </div>
  );
}
