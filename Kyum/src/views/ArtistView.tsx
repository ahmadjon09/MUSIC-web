"use client";

import { useEffect, useState } from "react";
import { Play, UserPlus } from "lucide-react";
import { api } from "@/lib/api";
import type { Artist, Track } from "@/lib/types";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";
import { useUi } from "@/stores/ui";
import { useArtistMetadata } from "@/lib/seo-client";

/** `/artist/:id` — profile header plus every track we have by them. */
export function ArtistView({ id }: { id: string }) {
  const [artist, setArtist] = useState<Artist | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const playAll = usePlayer((state) => state.playAll);
  const [followed, setFollowed] = useState(false);
  const toast = useUi((state) => state.toast);
  useArtistMetadata(artist ?? undefined);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const found = await api.artist(id);
        if (cancelled) return;
        setArtist(found);
        const list = await api.artistTracks(found.id, null, 50).catch(() => ({ items: [] as Track[] }));
        if (!cancelled) setTracks(list.items);
      } catch {
        if (!cancelled) setError("Ijrochini yuklab bo'lmadi.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) return <PageSpinner />;
  if (error || !artist) {
    return (
      <div className="page-enter px-4 pt-8 sm:px-6">
        <EmptyState title="Ijrochi topilmadi" description="Bu havola eski bo'lishi mumkin." action={{ label: "Qidiruv", href: "/search" }} />
      </div>
    );
  }

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 pb-10 sm:px-6">
      <header className="flex flex-col items-start gap-5 sm:flex-row sm:items-end">
        {artist.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={artist.image_url} alt="" className="size-36 rounded-full object-cover shadow-2xl ring-4 ring-accent/30 sm:size-44" />
        ) : (
          <span className="grid size-36 place-items-center rounded-full bg-gradient-to-br from-accent to-accent-2 text-5xl font-black text-white shadow-2xl ring-4 ring-accent/30 sm:size-44">
            {artist.name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-accent">Ijrochi</p>
          <h1 className="mt-1 text-3xl font-black tracking-tight sm:text-5xl">{artist.name}</h1>
          <p className="mt-1 text-xs text-ink-3">{tracks.length} trek katalogda</p>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => void playAll(tracks, 0)}
              disabled={tracks.length === 0}
              className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 disabled:opacity-40"
            >
              <Play size={16} fill="currentColor" /> Ijro etish
            </button>
            <button
              type="button"
              onClick={() => {
                setFollowed(!followed);
                toast(followed ? "O'chirildi" : "Kuzatuvga qo'shildi");
              }}
              className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-bold transition hover:border-ink-3/40"
            >
              <UserPlus size={15} /> {followed ? "Kuzatyapsan" : "Kuzatish"}
            </button>
          </div>
        </div>
      </header>

      <section className="mt-7" aria-label="Treklar">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-ink-3">Eng zo&apos;rlari</h2>
        {tracks.length === 0 && <p className="text-sm text-ink-3">Hozircha treklar yo&apos;q.</p>}
        {tracks.map((track, index) => (
          <TrackRow key={track.id} track={track} context={tracks} index={index} />
        ))}
      </section>
    </div>
  );
}
