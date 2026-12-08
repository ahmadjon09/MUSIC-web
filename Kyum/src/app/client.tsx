"use client";

import { useEffect, useMemo, useState } from "react";
import { A as Link } from "@/components/A";
import { Sparkles } from "lucide-react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { useLibrary } from "@/stores/library";
import { Shelf, TileCard } from "@/components/catalog/Shelf";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { buildMixes, type Mix } from "@/lib/mixes";

/**
 * Home: the shelves a returning listener expects, in the order they need them —
 * what they were playing, what was made for them, then the open catalogue.
 * Everything is client-fetched so the static shell paints instantly.
 */
export default function HomePage() {
  const history = useLibrary((state) => state.history);
  const likes = useLibrary((state) => state.likes);
  const hydrated = useLibrary((state) => state.hydrated);

  const [charts, setCharts] = useState<Track[]>([]);
  const [picks, setPicks] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [pool, setPool] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [chartList, recommendList, recentFeed] = await Promise.all([
          api.charts(50).catch(() => ({ items: [] as Track[] })),
          api.recommendations({ limit: 30 }).catch(() => ({ items: [] as Track[] })),
          api.feed().catch(() => ({ items: [] as Track[] })),
        ]);
        if (cancelled) return;
        const chartTracks = chartList.items;
        const recommendTracks = recommendList.items;
        const recentTracks = recentFeed.items;
        setCharts(chartTracks);
        setPicks(recommendTracks);
        setRecent(recentTracks);
        // The mix builder needs a pool that contains what the history refers to.
        const knownIds = [...new Set([...history.map((h) => h.id), ...Object.keys(likes)])].slice(0, 40);
        const known = knownIds.length
          ? (await api.lookup(knownIds).catch(() => ({ items: [] as Track[] }))).items
          : [];
        const merged = [...chartTracks, ...recommendTracks, ...recentTracks, ...known];
        const seen = new Set<string>();
        setPool(merged.filter((track) => !seen.has(track.id) && seen.add(track.id)));
      } catch {
        if (!cancelled) setError("Ma'lumotlarni yuklab bo'lmadi. Keyinroq urinib ko'ring.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // history/likes changes should recompute mixes without refetching charts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  const mixes: Mix[] = useMemo(() => buildMixes(pool, history, likes), [pool, history, likes]);

  const heroTrack = charts[0] ?? picks[0];

  if (loading && charts.length === 0) return <PageSpinner />;

  return (
    <div className="pb-10">
      {/* Hero: one bold statement, one play action. */}
      <section className="relative overflow-hidden px-4 pt-6 sm:px-6">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 -top-24 size-80 rounded-full opacity-30 blur-3xl"
          style={{ background: "radial-gradient(circle, var(--accent), transparent 70%)" }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -left-16 top-24 size-64 rounded-full opacity-20 blur-3xl"
          style={{ background: "radial-gradient(circle, var(--accent-2), transparent 70%)" }}
        />
        <div className="page-enter relative">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-accent">
            <Sparkles size={13} /> Bugun sen uchun
          </p>
          <h1 className="max-w-2xl text-3xl font-black leading-tight tracking-tight sm:text-4xl">
            {heroTrack ? heroTrack.title : "Musiqa shu yerda boshlanadi"}
          </h1>
          <p className="mt-1.5 max-w-xl text-sm text-ink-2">
            {heroTrack
              ? `${heroTrack.artist} va yana minglab treklar — pleylistlar, mikslar va reytinglar bilan.`
              : "Qidiruv, pleylistlar va avtomatik mikslar — hammasi bir joyda."}
          </p>
          {heroTrack && (
            <Link
              href={`/track/${heroTrack.id}`}
              className="mt-4 inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 active:scale-[0.98]"
            >
            Boshlash →
            </Link>
          )}
        </div>
      </section>

      {error && (
        <p className="mx-4 mt-6 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-ink-2 sm:mx-6" role="alert">
          {error}
        </p>
      )}

      <div className="mt-8 flex flex-col gap-8">
        {recent.length > 0 && <Shelf title="Davom ettiring" subtitle="O'ynatganlaring" tracks={recent} href="/library" />}

        {mixes.length > 0 && (
          <section aria-label="Avtomatik mikslar" className="page-enter">
            <div className="mb-3 px-4 sm:px-6">
              <h2 className="text-lg font-black tracking-tight sm:text-xl">Siz uchun</h2>
              <p className="text-xs text-ink-3">Tinglash tarixing asosida avtomatik yangilanadi</p>
            </div>
            <div className="flex gap-3 overflow-x-auto px-4 pb-1 sm:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {mixes.map((mix, i) => (
                <TileCard
                  key={mix.id}
                  href={`/playlist/mix:${mix.id}`}
                  title={mix.title}
                  subtitle={mix.description}
                  gradient={i + 1}
                  onPlay={() => {
                    void import("@/stores/player").then(({ usePlayer }) => usePlayer.getState().playAll(mix.tracks, 0));
                  }}
                />
              ))}
            </div>
          </section>
        )}

        {picks.length > 0 && <Shelf title="Tavsiyalar" subtitle="Tishingga mos keladiganlar" tracks={picks} />}

        {charts.length > 0 && (
          <section aria-label="Reytinglar" className="page-enter">
            <div className="mb-2 flex items-end justify-between px-4 sm:px-6">
              <div>
                <h2 className="text-lg font-black tracking-tight sm:text-xl">Hozir trendy</h2>
                <p className="text-xs text-ink-3">Eng ko&apos;p eshitilayotganlar</p>
              </div>
              <Link href="/charts" className="text-xs font-semibold text-ink-3 hover:text-ink">
                Barchasi →
              </Link>
            </div>
            <div className="px-2 sm:px-4">
              {charts.slice(0, 8).map((track, index) => (
                <TrackRow key={track.id} track={track} context={charts} index={index} rank={index + 1} />
              ))}
            </div>
          </section>
        )}

        {!loading && charts.length === 0 && !error && (
          <p className="px-4 text-sm text-ink-3 sm:px-6">Katalog hozircha bo&apos;sh — serverni tekshiring.</p>
        )}
      </div>
    </div>
  );
}
