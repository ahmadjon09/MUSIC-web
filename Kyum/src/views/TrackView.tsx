"use client";

import { useEffect, useState } from "react";
import { Heart, ListPlus, Play, Share2 } from "lucide-react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { Artwork } from "@/components/player/PlayerBar";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";
import { useLibrary } from "@/stores/library";
import { useUi } from "@/stores/ui";
import { mmss } from "@/lib/format";
import { A } from "@/components/A";
import { useTrackMetadata } from "@/lib/seo-client";

/** `/track/:id` — the per-song page: shareable, reloadable, playable. */
export function TrackView({ id }: { id: string }) {
  const [track, setTrack] = useState<Track | null>(null);
  const [related, setRelated] = useState<Track[]>([]);
  const [lyrics, setLyrics] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const playAll = usePlayer((state) => state.playAll);
  const enqueue = usePlayer((state) => state.enqueue);
  const liked = useLibrary((state) => Boolean(state.likes[id]));
  const toggleLike = useLibrary((state) => state.toggleLike);
  const toast = useUi((state) => state.toast);
  useTrackMetadata(track ?? undefined);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const { track: found } = await api.track(id);
        if (cancelled) return;
        setTrack(found);
        const [relatedList, lyricData] = await Promise.all([
          api.related(found.id, 12).catch(() => ({ items: [] as Track[] })),
          api.lyrics(found.id).catch((): { available: boolean; text?: string } => ({ available: false })),
        ]);
        if (cancelled) return;
        setRelated(relatedList.items.filter((item) => item.id !== found.id));
        setLyrics(lyricData.available && lyricData.text ? lyricData.text : null);
      } catch {
        if (!cancelled) setError("Treklarni yuklab bo'lmadi.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) return <PageSpinner />;
  if (error || !track) {
    return (
      <div className="page-enter px-4 pt-8 sm:px-6">
        <EmptyState title="Trek topilmadi" description="Bu havola eski yoki o'chirilgan bo'lishi mumkin." action={{ label: "Qidiruvga o'tish", href: "/search" }} />
      </div>
    );
  }

  const duration = (track.duration_ms || 0) / 1000;

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 pb-10 sm:px-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <Artwork track={track} size={200} className="!size-44 !rounded-2xl shadow-2xl sm:!size-52" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-accent">Trek</p>
          <h1 className="mt-1 text-3xl font-black leading-tight tracking-tight sm:text-4xl">{track.title}</h1>
          <p className="mt-1.5 text-sm text-ink-2">
            <A href={`/search?q=${encodeURIComponent(track.artist)}`} className="font-semibold hover:underline">
              {track.artist}
            </A>
            {track.album ? <span className="text-ink-3"> · {track.album}</span> : null}
          </p>
          <p className="mt-1 text-xs text-ink-3">
            {mmss(duration)} {track.genre ? `· ${track.genre}` : ""} {track.plays ? `· ${track.plays} tinglov` : ""}
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void playAll([track, ...related], 0)}
              className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 active:scale-[0.98]"
            >
              <Play size={16} fill="currentColor" /> Ijro etish
            </button>
            <button
              type="button"
              onClick={() => {
                enqueue([track]);
                toast("Navbatga qo'shildi");
              }}
              className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-bold transition hover:border-ink-3/40"
            >
              <ListPlus size={16} /> Navbatga
            </button>
            <button
              type="button"
              onClick={() => void toggleLike(track).then(() => toast(liked ? "O'chirildi" : "Yoqqanlarga qo'shildi"))}
              className={`grid size-10 place-items-center rounded-full border border-line transition ${liked ? "border-accent/40 text-accent" : "text-ink-3 hover:text-ink"}`}
              aria-label={liked ? "Yoqqanlardan olib tashlash" : "Yoqqanlarga qo'shish"}
              aria-pressed={liked}
            >
              <Heart size={17} fill={liked ? "currentColor" : "none"} />
            </button>
            <button
              type="button"
              onClick={() => {
                const url = `${window.location.origin}/track/${track.id}`;
                void navigator.clipboard?.writeText(url).then(() => toast("Havola nusxalandi"));
              }}
              className="grid size-10 place-items-center rounded-full border border-line text-ink-3 transition hover:text-ink"
              aria-label="Havolani nusxalash"
            >
              <Share2 size={16} />
            </button>
          </div>
        </div>
      </header>

      {lyrics && (
        <section className="mt-8" aria-label="So'zlar">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-ink-3">So&apos;zlar</h2>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-2xl border border-line bg-surface p-4 font-sans text-sm leading-relaxed text-ink-2">
            {lyrics}
          </pre>
        </section>
      )}

      {related.length > 0 && (
        <section className="mt-8" aria-label="O'xshash treklar">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-ink-3">O&apos;xshash treklar</h2>
          {related.map((item, index) => (
            <TrackRow key={item.id} track={item} context={related} index={index} />
          ))}
        </section>
      )}
    </div>
  );
}
