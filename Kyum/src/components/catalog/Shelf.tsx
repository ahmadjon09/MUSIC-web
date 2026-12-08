"use client";

import { A as Link } from "@/components/A";
import { Play } from "lucide-react";
import type { Track } from "@/lib/types";
import { usePlayer } from "@/stores/player";
import { Artwork } from "@/components/player/PlayerBar";

/** A titled row of cards: the home page's unit of rhythm. */
export function Shelf({
  title,
  href,
  tracks,
  subtitle,
}: {
  title: string;
  /** "See all" target; omit for shelves that are already complete. */
  href?: string;
  tracks: Track[];
  subtitle?: string;
}) {
  const playAll = usePlayer((state) => state.playAll);
  if (tracks.length === 0) return null;

  return (
    <section aria-label={title} className="page-enter">
      <div className="mb-3 flex items-end justify-between gap-3 px-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-black tracking-tight sm:text-xl">{title}</h2>
          {subtitle && <p className="truncate text-xs text-ink-3">{subtitle}</p>}
        </div>
        {href && (
          <Link href={href} className="shrink-0 text-xs font-semibold text-ink-3 hover:text-ink">
            Barchasi →
          </Link>
        )}
      </div>
      <div className="flex gap-3 overflow-x-auto px-4 pb-1 sm:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tracks.map((track, index) => (
          <Card key={`${track.id}-${index}`} track={track} onPlay={() => void playAll(tracks, index)} />
        ))}
      </div>
    </section>
  );
}

function Card({ track, onPlay }: { track: Track; onPlay: () => void }) {
  return (
    <div className="group w-36 shrink-0 sm:w-44">
      <div className="relative mb-2 overflow-hidden rounded-2xl shadow-card">
        <Artwork track={track} size={176} className="w-full !rounded-2xl transition duration-300 group-hover:scale-[1.03]" />
        <button
          type="button"
          onClick={onPlay}
          aria-label={`${track.title} — ijro etish`}
          className="absolute bottom-2 right-2 grid size-10 place-items-center rounded-full bg-accent text-white opacity-0 shadow-lg shadow-accent/40 transition-all duration-200 translate-y-1 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100"
        >
          <Play size={17} fill="currentColor" className="ml-0.5" />
        </button>
      </div>
      <Link href={`/track/${track.id}`} className="block truncate text-sm font-semibold hover:underline">
        {track.title}
      </Link>
      <Link href={`/search?q=${encodeURIComponent(track.artist)}`} className="block truncate text-xs text-ink-3 hover:text-ink-2">
        {track.artist}
      </Link>
    </div>
  );
}

/** Big square card for playlists / mixes (not tracks). */
export function TileCard({
  href,
  title,
  subtitle,
  gradient = 0,
  onPlay,
}: {
  href: string;
  title: string;
  subtitle?: string;
  gradient?: number;
  onPlay?: () => void;
}) {
  return (
    <div className="group w-40 shrink-0 sm:w-48">
      <div className="relative mb-2 aspect-square overflow-hidden rounded-2xl shadow-card" style={{ background: `linear-gradient(135deg, hsl(${(gradient * 47) % 360} 65% 42%), hsl(${(gradient * 47 + 70) % 360} 70% 22%))` }}>
        <span className="absolute inset-0 grid place-items-center p-4 text-center text-sm font-black text-white/95">{title}</span>
        {onPlay && (
          <button
            type="button"
            onClick={onPlay}
            aria-label={`${title} — ijro etish`}
            className="absolute bottom-2.5 right-2.5 grid size-10 place-items-center rounded-full bg-white text-black opacity-0 shadow-lg transition-all duration-200 translate-y-1 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100"
          >
            <Play size={17} fill="currentColor" className="ml-0.5" />
          </button>
        )}
      </div>
      <Link href={href} className="block truncate text-sm font-semibold hover:underline">
        {title}
      </Link>
      {subtitle && <p className="line-clamp-2 text-xs text-ink-3">{subtitle}</p>}
    </div>
  );
}
