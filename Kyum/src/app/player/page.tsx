"use client";

import { A as Link } from "@/components/A";
import { ChevronDown, Heart, ListMusic, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2 } from "lucide-react";
import { usePlayer } from "@/stores/player";
import { useLibrary } from "@/stores/library";
import { useUi } from "@/stores/ui";
import { mmss } from "@/lib/format";
import { Artwork } from "@/components/player/PlayerBar";
import { EmptyState } from "@/components/ui/EmptyState";

/**
 * The full-screen player is a ROUTE, not an overlay: it has its own URL, it
 * survives reloads, and the audio never restarts when you enter or leave it.
 * The artwork is the page's background — blurred, scaled, the way a record
 * sleeve fills a room.
 */
export default function FullPlayerPage() {
  const { queue, index, playing, loading, position, duration, volume, shuffle, repeat, toggle, next, prev, seek, setVolume, toggleShuffle, cycleRepeat } =
    usePlayer();
  const track = queue[index];
  const liked = useLibrary((state) => (track ? Boolean(state.likes[track.id]) : false));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const toast = useUi((state) => state.toast);

  if (!track) {
    return (
      <div className="page-enter px-4 pt-10 sm:px-6">
        <EmptyState title="Pleyer bo'sh" description="Biror trekni ijro eting — u shu yerda katta ko'rinishda ochiladi." action={{ label: "Reytinglarni ko'rish", href: "/charts" }} />
      </div>
    );
  }

  const progress = duration > 0 ? (position / duration) * 100 : 0;
  const RepeatIcon = repeat === "track" ? Repeat1 : Repeat;

  return (
    <div className="relative min-h-[calc(100dvh-8rem)] overflow-hidden">
      {/* Ambient backdrop from the artwork itself */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 scale-125 opacity-35 blur-3xl saturate-150"
        style={{
          background: track.artwork_url
            ? `url(${track.artwork_url}) center/cover`
            : "linear-gradient(135deg, var(--accent), var(--accent-2))",
        }}
      />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-b from-bg/40 via-bg/70 to-bg" />

      <div className="page-enter mx-auto flex min-h-[calc(100dvh-8rem)] max-w-lg flex-col px-5 pb-8 pt-4">
        <div className="mb-4 flex items-center justify-between">
          <Link
            href="/"
            className="grid size-10 place-items-center rounded-full bg-surface/70 text-ink-2 backdrop-blur transition hover:text-ink"
            aria-label="Yopish"
          >
            <ChevronDown size={20} />
          </Link>
          <span className="text-[11px] font-bold uppercase tracking-widest text-ink-3">Hozir ijro etilmoqda</span>
          <Link href="/queue" className="grid size-10 place-items-center rounded-full bg-surface/70 text-ink-2 backdrop-blur transition hover:text-ink" aria-label="Navbat">
            <ListMusic size={18} />
          </Link>
        </div>

        <div className="relative mx-auto aspect-square w-full max-w-sm">
          <Artwork track={track} size={480} className="!size-full !rounded-3xl shadow-2xl" />
        </div>

        <div className="mt-6 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-black tracking-tight">{track.title}</h1>
            <Link
              href={`/search?q=${encodeURIComponent(track.artist)}`}
              className="mt-0.5 block truncate text-sm font-medium text-ink-2 hover:text-ink hover:underline"
            >
              {track.artist}
            </Link>
          </div>
          <button
            type="button"
            onClick={() => void toggleLike(track).then(() => toast(liked ? "O'chirildi" : "Yoqqanlarga qo'shildi"))}
            className={`mt-1 grid size-11 shrink-0 place-items-center rounded-full transition ${liked ? "text-accent" : "text-ink-3 hover:text-ink"}`}
            aria-label={liked ? "Yoqqanlardan olib tashlash" : "Yoqqanlarga qo'shish"}
            aria-pressed={liked}
          >
            <Heart size={22} fill={liked ? "currentColor" : "none"} />
          </button>
        </div>

        {/* Seek */}
        <div className="mt-5">
          <input
            type="range"
            className="kyum-range w-full"
            min={0}
            max={Math.max(duration, 0.1)}
            step={0.5}
            value={position}
            onChange={(event) => seek(Number(event.target.value))}
            aria-label="Joy"
            style={{ background: `linear-gradient(to right, var(--accent) ${progress}%, var(--surface-2) ${progress}%)` }}
          />
          <div className="mt-1 flex justify-between text-[11px] tabular-nums text-ink-3">
            <span>{mmss(position)}</span>
            <span>-{mmss(Math.max(0, duration - position))}</span>
          </div>
        </div>

        {/* Transport */}
        <div className="mt-3 flex items-center justify-between">
          <button
            type="button"
            onClick={toggleShuffle}
            className={`grid size-11 place-items-center rounded-full transition ${shuffle ? "text-accent" : "text-ink-3 hover:text-ink"}`}
            aria-label="Tasodifiy tartib"
            aria-pressed={shuffle}
          >
            <Shuffle size={19} />
          </button>
          <button type="button" onClick={() => void prev()} className="grid size-12 place-items-center rounded-full text-ink transition hover:bg-surface-hover" aria-label="Oldingi">
            <SkipBack size={26} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={toggle}
            className="grid size-16 place-items-center rounded-full bg-accent text-white shadow-xl shadow-accent/40 transition hover:brightness-110 active:scale-95"
            aria-label={playing ? "To'xtatish" : "Ishga tushirish"}
          >
            {loading ? (
              <span className="size-6 animate-spin rounded-full border-[3px] border-white/40 border-t-white" aria-hidden />
            ) : playing ? (
              <Pause size={28} fill="currentColor" />
            ) : (
              <Play size={28} fill="currentColor" className="ml-1" />
            )}
          </button>
          <button type="button" onClick={() => void next()} className="grid size-12 place-items-center rounded-full text-ink transition hover:bg-surface-hover" aria-label="Keyingi">
            <SkipForward size={26} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={cycleRepeat}
            className={`grid size-11 place-items-center rounded-full transition ${repeat !== "off" ? "text-accent" : "text-ink-3 hover:text-ink"}`}
            aria-label={`Takror: ${repeat}`}
          >
            <RepeatIcon size={19} />
          </button>
        </div>

        {/* Volume (mobile: quiet slider under the controls) */}
        <div className="mt-5 flex items-center gap-3 rounded-2xl bg-surface/60 px-4 py-2.5 backdrop-blur">
          <Volume2 size={16} className="shrink-0 text-ink-3" aria-hidden />
          <input
            type="range"
            className="kyum-range flex-1"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(event) => setVolume(Number(event.target.value))}
            aria-label="Ovoz balandligi"
            style={{ background: `linear-gradient(to right, var(--accent) ${volume * 100}%, var(--surface-2) ${volume * 100}%)` }}
          />
          <span className="w-9 text-right text-[11px] tabular-nums text-ink-3">{Math.round(volume * 100)}%</span>
        </div>

        <p className="mt-4 text-center text-[11px] text-ink-3">
          {index + 1}/{queue.length} · <Link href={`/track/${track.id}`} className="underline hover:text-ink-2">Trek sahifasi</Link>
        </p>
      </div>
    </div>
  );
}
