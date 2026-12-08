"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";
import { Play, TrendingUp } from "lucide-react";

/** Charts: the ordered list, the way a chart should read — ranks, not cards. */
export default function ChartsPage() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const playAll = usePlayer((state) => state.playAll);

  useEffect(() => {
    let cancelled = false;
    void api
      .charts(50)
      .then((list) => !cancelled && setTracks(list.items))
      .catch(() => !cancelled && setError(true))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="page-enter mx-auto max-w-3xl px-4 pt-6 pb-10 sm:px-6">
      <div className="mb-5 flex items-end justify-between gap-3">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-accent">
            <TrendingUp size={13} /> Reytinglar
          </p>
          <h1 className="mt-1 text-2xl font-black tracking-tight sm:text-3xl">Hozir trendy</h1>
          <p className="text-xs text-ink-3">Eng ko&apos;p eshitilayotgan treklar</p>
        </div>
        <button
          type="button"
          onClick={() => void playAll(tracks, 0)}
          disabled={tracks.length === 0}
          className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-bold text-white shadow-lg shadow-accent/25 transition hover:brightness-110 disabled:opacity-40"
        >
          <Play size={15} fill="currentColor" /> Ijro etish
        </button>
      </div>

      {loading && <PageSpinner />}
      {error && <EmptyState title="Reyting yuklanmadi" description="Server bilan aloqa uzildi — keyinroq urinib ko'ring." action={{ label: "Bosh sahifa", href: "/" }} />}
      {!loading && !error && tracks.length === 0 && <EmptyState title="Reyting bo'sh" description="Katalog hozircha ro'yxatdan o'tmagan." action={{ label: "Bosh sahifa", href: "/" }} />}
      {tracks.map((track, index) => (
        <TrackRow key={track.id} track={track} context={tracks} index={index} rank={index + 1} />
      ))}
    </div>
  );
}
