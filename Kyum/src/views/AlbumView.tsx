"use client";

import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";
import { mmss } from "@/lib/format";
import { useAlbumMetadata } from "@/lib/seo-client";

/**
 * `/album/:id` — albums are a property of tracks in this catalogue, so the
 * page is seeded from one known track id and completed by an album search.
 */
export function AlbumView({ id }: { id: string }) {
  const [album, setAlbum] = useState<{ name: string; artist: string } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const playAll = usePlayer((state) => state.playAll);
  useAlbumMetadata(album ? { id, name: album.name, artist: album.artist } : undefined, tracks);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const { track: seed } = await api.track(id);
        if (cancelled) return;
        const albumName = seed.album?.trim();
        if (!albumName) {
          setError("Bu trekning albomi ko'rsatilmagan.");
          return;
        }
        setAlbum({ name: albumName, artist: seed.artist });
        const found = await api.searchTracks(albumName, null, 50).catch(() => ({ items: [] as Track[] }));
        if (cancelled) return;
        const sameAlbum = found.items.filter((track) => (track.album ?? "").trim() === albumName);
        const ordered = sameAlbum.some((track) => track.id === seed.id)
          ? sameAlbum
          : [seed, ...sameAlbum.filter((track) => track.id !== seed.id)];
        setTracks(ordered);
      } catch {
        if (!cancelled) setError("Albomni yuklab bo'lmadi.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) return <PageSpinner />;
  if (error || !album) {
    return (
      <div className="page-enter px-4 pt-8 sm:px-6">
        <EmptyState title="Albom topilmadi" description={error ?? "Bu havola eski bo'lishi mumkin."} action={{ label: "Qidiruv", href: "/search" }} />
      </div>
    );
  }

  const total = tracks.reduce((sum, track) => sum + (track.duration_ms || 0), 0) / 1000;

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 pb-10 sm:px-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <span aria-hidden className="grid size-40 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-ink to-accent text-5xl font-black text-white shadow-2xl sm:size-52">
          ▶
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-accent">Albom</p>
          <h1 className="mt-1 text-3xl font-black tracking-tight sm:text-4xl">{album.name}</h1>
          <p className="mt-1 text-sm text-ink-2">{album.artist}</p>
          <p className="mt-1 text-xs text-ink-3">
            {tracks.length} trek · {mmss(total)}
          </p>
          <button
            type="button"
            onClick={() => void playAll(tracks, 0)}
            disabled={tracks.length === 0}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 disabled:opacity-40"
          >
            <Play size={16} fill="currentColor" /> Ijro etish
          </button>
        </div>
      </header>

      <section className="mt-7" aria-label="Treklar">
        {tracks.map((track, index) => (
          <TrackRow key={track.id} track={track} context={tracks} index={index} rank={index + 1} showArtwork={false} />
        ))}
      </section>
    </div>
  );
}
