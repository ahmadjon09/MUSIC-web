"use client";

import { A as Link } from "@/components/A";
import { useState } from "react";
import { Heart, ListPlus, MoreHorizontal, Play } from "lucide-react";
import type { Track } from "@/lib/types";
import { mmss } from "@/lib/format";
import { usePlayer } from "@/stores/player";
import { useLibrary } from "@/stores/library";
import { useUi } from "@/stores/ui";
import { Artwork } from "@/components/player/PlayerBar";

interface TrackRowProps {
  track: Track;
  /** Everything that plays when this row is clicked, in order. */
  context: Track[];
  index: number;
  /** Show the position number (charts, playlists). */
  rank?: number;
  showArtwork?: boolean;
}

/** One line of the catalogue: the unit every list is built from. */
export function TrackRow({ track, context, index, rank, showArtwork = true }: TrackRowProps) {
  const playAll = usePlayer((state) => state.playAll);
  const current = usePlayer((state) => state.queue[state.index]?.id);
  const playing = usePlayer((state) => state.playing);
  const liked = useLibrary((state) => Boolean(state.likes[track.id]));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const addToPlaylist = useLibrary((state) => state.addToPlaylist);
  const playlists = useLibrary((state) => state.playlists);
  const toast = useUi((state) => state.toast);
  const isCurrent = current === track.id;

  return (
    <div
      className={`group grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl px-2.5 py-2 transition-colors sm:grid-cols-[auto_1fr_auto_auto] ${
        isCurrent ? "bg-surface-hover" : "hover:bg-surface-hover/70"
      }`}
    >
      <button
        type="button"
        onClick={() => void playAll(context, index)}
        className="relative grid size-9 shrink-0 place-items-center rounded-lg"
        aria-label={`${track.title} — ijro etish`}
      >
        {showArtwork && <Artwork track={track} size={36} className="group-hover:opacity-60" />}
        <span className="absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
          {isCurrent && playing ? (
            <span className="flex h-4 items-end gap-0.5" aria-hidden>
              <i className="block w-1 animate-[kyum-eq_0.9s_ease-in-out_infinite] rounded bg-accent" style={{ height: "100%" }} />
              <i className="block w-1 animate-[kyum-eq_0.9s_ease-in-out_0.2s_infinite] rounded bg-accent" style={{ height: "70%" }} />
              <i className="block w-1 animate-[kyum-eq_0.9s_ease-in-out_0.4s_infinite] rounded bg-accent" style={{ height: "90%" }} />
            </span>
          ) : (
            <Play size={16} fill="currentColor" className="text-ink" />
          )}
        </span>
        {rank !== undefined && !showArtwork && (
          <span className="text-sm tabular-nums text-ink-3 group-hover:hidden">{rank}</span>
        )}
      </button>

      <div className="min-w-0">
        <Link href={`/track/${track.id}`} className={`block truncate text-sm font-semibold hover:underline ${isCurrent ? "text-accent" : ""}`}>
          {track.title}
        </Link>
        <span className="flex min-w-0 items-center gap-1 text-xs text-ink-3">
          <Link href={track.artist ? `/search?q=${encodeURIComponent(track.artist)}` : "#"} className="truncate hover:text-ink-2 hover:underline">
            {track.artist}
          </Link>
          {track.album ? (
            <span className="hidden truncate sm:inline"> · {track.album}</span>
          ) : null}
        </span>
      </div>

      <div className="hidden items-center gap-1 sm:flex">
        <button
          type="button"
          onClick={() => void toggleLike(track).then(() => toast(liked ? "O'chirildi" : "Yoqqanlarga qo'shildi"))}
          className={`grid size-8 place-items-center rounded-full transition opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 ${
            liked ? "text-accent opacity-100" : "text-ink-3 hover:text-ink"
          }`}
          aria-label={liked ? "Yoqqanlardan olib tashlash" : "Yoqqanlarga qo'shish"}
          aria-pressed={liked}
        >
          <Heart size={15} fill={liked ? "currentColor" : "none"} />
        </button>
        <PlaylistMenu track={track} playlists={playlists} onAdd={(id, name) => void addToPlaylist(id, track.id).then(() => toast(`"${name}" pleylistiga qo'shildi`))} />
      </div>

      <span className="w-10 text-right text-xs tabular-nums text-ink-3 sm:w-12">{mmss((track.duration_ms || 0) / 1000)}</span>
    </div>
  );
}

function PlaylistMenu({
  track,
  playlists,
  onAdd,
}: {
  track: Track;
  playlists: Array<{ id: string; name: string }>;
  onAdd: (id: string, name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="grid size-8 place-items-center rounded-full text-ink-3 opacity-0 transition hover:text-ink group-hover:opacity-100 group-focus-within:opacity-100"
        aria-label={`"${track.title}" pleylistga qo'shish`}
        aria-expanded={open}
      >
        <ListPlus size={15} />
      </button>
      {open && (
        <>
          <button type="button" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpen(false)} aria-label="Yopish" />
          <div className="absolute right-0 top-10 z-20 max-h-56 w-48 overflow-auto rounded-xl border border-line bg-elevated p-1.5 shadow-card page-enter">
            {playlists.length === 0 && <p className="px-2 py-2 text-xs text-ink-3">Hozircha pleylist yo&apos;q</p>}
            {playlists.map((playlist) => (
              <button
                key={playlist.id}
                type="button"
                onClick={() => {
                  onAdd(playlist.id, playlist.name);
                  setOpen(false);
                }}
                className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-xs font-medium hover:bg-surface-hover"
              >
                {playlist.name}
              </button>
            ))}
          </div>
        </>
      )}
      <MoreHorizontal className="hidden" aria-hidden />
    </div>
  );
}
