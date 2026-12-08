"use client";

import { Suspense, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";
import { Play } from "lucide-react";

type Params = Promise<{ slug: string }>;

function GenreTracks({ slug }: { slug: string }) {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [error, setError] = useState(false);
  const playAll = usePlayer((state) => state.playAll);

  useEffect(() => {
    let cancelled = false;
    void api
      .genre(slug, 50)
      .then((list) => !cancelled && setTracks(list.items))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [slug]);

  if (!tracks && !error) return <PageSpinner />;
  if (error) return <EmptyState title="Janr yuklanmadi" description="Server bilan aloqa uzildi." action={{ label: "Janrlar", href: "/genres" }} />;
  const items = tracks ?? [];
  if (items.length === 0) {
    return <EmptyState title="Bu janrda treklar yo'q" description="Boshqa janrni ko'rib chiqing." action={{ label: "Barcha janrlar", href: "/genres" }} />;
  }

  return (
    <>
      <div className="mb-4">
        <button
          type="button"
          onClick={() => void playAll(items, 0)}
          className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110"
        >
          <Play size={16} fill="currentColor" /> Ijro etish
        </button>
      </div>
      {items.map((track, index) => (
        <TrackRow key={track.id} track={track} context={items} index={index} rank={index + 1} />
      ))}
    </>
  );
}

export function GenreClient({ params }: { params: Params }) {
  const [slug, setSlug] = useState<string>("");
  useEffect(() => {
    void params.then(({ slug: value }) => setSlug(value));
  }, [params]);

  if (!slug) return <PageSpinner />;
  return (
    <div className="page-enter mx-auto max-w-3xl px-4 pt-6 pb-10 sm:px-6">
      <h1 className="mb-5 text-2xl font-black tracking-tight capitalize">{slug.replace(/-/g, " ")}</h1>
      <Suspense fallback={<PageSpinner />}>
        <GenreTracks slug={slug} />
      </Suspense>
    </div>
  );
}
