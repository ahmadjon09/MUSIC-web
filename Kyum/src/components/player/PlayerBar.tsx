"use client";

import Link from "next/link";
import { Heart, ListMusic, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2 } from "lucide-react";
import { usePlayer } from "@/stores/player";
import { useLibrary } from "@/stores/library";
import { useUi } from "@/stores/ui";
import { mmss } from "@/lib/format";

/**
 * The bar that never leaves: fixed above the bottom nav on mobile, fixed at
 * the bottom edge on desktop. Tapping the artwork opens the route-based
 * full-screen player — the sound does not care which page is showing.
 */
export function PlayerBar() {
  const { queue, index, playing, loading, position, duration, volume, shuffle, repeat, toggle, next, prev, seek, setVolume, toggleShuffle, cycleRepeat } =
    usePlayer();
  const track = queue[index];
  const isLiked = useLibrary((state) => (track ? Boolean(state.likes[track.id]) : false));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const toast = useUi((state) => state.toast);

  if (!track) return null;
  const progress = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  const RepeatIcon = repeat === "track" ? Repeat1 : Repeat;

  return (
    <div className="fixed inset-x-0 bottom-[57px] z-30 border-t border-line/70 bg-bg/90 backdrop-blur-xl lg:bottom-0">
      {/* Mobile: a compact row; desktop: full controls. */}
      <div className="mx-auto flex max-w-screen-2xl items-center gap-3 px-3 py-2 sm:px-5">
        <Link href="/player" className="group flex min-w-0 flex-1 items-center gap-3 sm:flex-none sm:w-72">
          <Artwork track={track} size={44} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold leading-tight">{track.title}</span>
            <span className="block truncate text-xs text-ink-3">{track.artist}</span>
          </span>
        </Link>

        {/* Seek: desktop only in the bar (mobile gets the full player). */}
        <div className="hidden flex-1 items-center gap-2 sm:flex">
          <span className="w-10 text-right text-[11px] tabular-nums text-ink-3">{mmss(position)}</span>
          <input
            type="range"
            className="kyum-range flex-1"
            min={0}
            max={Math.max(duration, 0.1)}
            step={0.5}
            value={position}
            onChange={(event) => seek(Number(event.target.value))}
            aria-label="Joy"
            style={{ background: `linear-gradient(to right, var(--accent) ${progress}%, var(--surface-2) ${progress}%)` }}
          />
          <span className="w-10 text-[11px] tabular-nums text-ink-3">{mmss(duration)}</span>
        </div>

        <div className="flex items-center gap-0.5 sm:gap-1">
          <button
            type="button"
            onClick={toggleShuffle}
            className={`hidden size-8 place-items-center rounded-full hover:bg-surface-hover sm:grid ${shuffle ? "text-accent" : "text-ink-3"}`}
            aria-label="Tasodifiy tartib"
            aria-pressed={shuffle}
          >
            <Shuffle size={15} />
          </button>
          <button type="button" onClick={() => void prev()} className="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-surface-hover" aria-label="Oldingi">
            <SkipBack size={18} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={toggle}
            className="grid size-10 place-items-center rounded-full bg-ink text-bg transition hover:scale-105 active:scale-95"
            aria-label={playing ? "To'xtatish" : "Ishga tushirish"}
          >
            {loading ? (
              <span className="size-4 animate-spin rounded-full border-2 border-bg border-t-transparent" aria-hidden />
            ) : playing ? (
              <Pause size={18} fill="currentColor" />
            ) : (
              <Play size={18} fill="currentColor" className="ml-0.5" />
            )}
          </button>
          <button type="button" onClick={() => void next()} className="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-surface-hover" aria-label="Keyingi">
            <SkipForward size={18} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={cycleRepeat}
            className={`hidden size-8 place-items-center rounded-full hover:bg-surface-hover sm:grid ${repeat !== "off" ? "text-accent" : "text-ink-3"}`}
            aria-label={`Takror: ${repeat}`}
          >
            <RepeatIcon size={15} />
          </button>
        </div>

        <div className="hidden items-center gap-2 lg:flex">
          <button
            type="button"
            onClick={() => {
              if (track) void toggleLike(track).then(() => toast(isLiked ? "O'chirildi" : "Yoqqanlarga qo'shildi"));
            }}
            className={`grid size-8 place-items-center rounded-full hover:bg-surface-hover ${isLiked ? "text-accent" : "text-ink-3"}`}
            aria-label={isLiked ? "Yoqqanlardan olib tashlash" : "Yoqqanlarga qo'shish"}
            aria-pressed={isLiked}
          >
            <Heart size={15} fill={isLiked ? "currentColor" : "none"} />
          </button>
          <Link href="/queue" className="grid size-8 place-items-center rounded-full text-ink-3 hover:bg-surface-hover" aria-label="Navbat">
            <ListMusic size={15} />
          </Link>
          <Volume2 size={15} className="text-ink-3" aria-hidden />
          <input
            type="range"
            className="kyum-range w-20"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(event) => setVolume(Number(event.target.value))}
            aria-label="Ovoz balandligi"
            style={{ background: `linear-gradient(to right, var(--accent) ${volume * 100}%, var(--surface-2) ${volume * 100}%)` }}
          />
        </div>
      </div>
      {/* Mobile progress hairline */}
      <div className="h-0.5 w-full bg-surface-2 sm:hidden" aria-hidden>
        <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${progress}%` }} />
      </div>
    </div>
  );
}

/** Artwork with the API's gradient fallback when a track has no image. */
export function Artwork({ track, size = 48, className = "" }: { track: { title: string; artwork_url?: string | null }; size?: number; className?: string }) {
  if (track.artwork_url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- remote artwork, no optimizer on static export
      <img
        src={track.artwork_url}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        className={`shrink-0 rounded-lg object-cover shadow-card ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  const hue = [...track.title].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-lg font-black text-white/90 shadow-card ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.4,
        background: `linear-gradient(135deg, hsl(${hue} 70% 45%), hsl(${(hue + 60) % 360} 70% 30%))`,
      }}
    >
      {track.title.slice(0, 1).toUpperCase()}
    </span>
  );
}
