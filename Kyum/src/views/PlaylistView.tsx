"use client";

import { useEffect, useMemo, useState } from "react";
import { Play, Shuffle, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import type { Playlist, Track } from "@/lib/types";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";
import { useLibrary } from "@/stores/library";
import { useUi } from "@/stores/ui";
import { buildMixes } from "@/lib/mixes";
import { usePlaylistMetadata } from "@/lib/seo-client";

/**
 * `/playlist/:id` — a real playlist (`pl-…` from the account) or an
 * auto-generated mix (`mix:…`, recomputed from this listener's history).
 */
export function PlaylistView({ id }: { id: string }) {
  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const playAll = usePlayer((state) => state.playAll);
  const history = useLibrary((state) => state.history);
  const likes = useLibrary((state) => state.likes);
  const removeFromPlaylist = useLibrary((state) => state.removeFromPlaylist);
  const toast = useUi((state) => state.toast);
  usePlaylistMetadata(playlist ?? undefined);

  const isMix = id.startsWith("mix:");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        if (isMix) {
          // Mixes are computed where the history lives: rebuild the same pool
          // Home used, then re-run the deterministic builders.
          const [chartList, recommendList] = await Promise.all([
            api.charts(50).catch(() => ({ items: [] as Track[] })),
            api.recommendations({ limit: 30 }).catch(() => ({ items: [] as Track[] })),
          ]);
          const knownIds = [...new Set([...history.map((h) => h.id), ...Object.keys(likes)])].slice(0, 40);
          const known = knownIds.length ? (await api.lookup(knownIds).catch(() => ({ items: [] as Track[] }))).items : [];
          const seen = new Set<string>();
          const pool = [...chartList.items, ...recommendList.items, ...known].filter((t) => !seen.has(t.id) && seen.add(t.id));
          const mix = buildMixes(pool, history, likes).find((m) => `mix:${m.id}` === id);
          if (cancelled) return;
          if (!mix) {
            setError("Mix hozircha shakllanmagan — bir necha trek tinglang.");
          } else {
            setPlaylist({ id, name: mix.title, description: mix.description, track_ids: mix.tracks.map((t) => t.id) });
            setTracks(mix.tracks);
          }
        } else {
          const found = await api.playlist(id);
          if (cancelled) return;
          setPlaylist(found);
          const ids = found.track_ids ?? [];
          const loaded = ids.length ? (await api.lookup(ids)).items : [];
          if (cancelled) return;
          // Preserve playlist order (lookup may return any order).
          const byId = new Map(loaded.map((track) => [track.id, track]));
          setTracks(ids.map((trackId) => byId.get(trackId)).filter((track): track is Track => Boolean(track)));
        }
      } catch {
        if (!cancelled) setError("Pleylistni yuklab bo'lmadi.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const totalSeconds = useMemo(() => tracks.reduce((sum, track) => sum + (track.duration_ms || 0), 0) / 1000, [tracks]);

  if (loading) return <PageSpinner />;
  if (error || !playlist) {
    return (
      <div className="page-enter px-4 pt-8 sm:px-6">
        <EmptyState title="Pleylist topilmadi" description={error ?? "Bu pleylist mavjud emas."} action={{ label: "Kutubxonaga", href: "/library" }} />
      </div>
    );
  }

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 pb-10 sm:px-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <span
          aria-hidden
          className="grid size-40 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-accent to-accent-2 text-5xl font-black text-white shadow-2xl sm:size-52"
        >
          ♪
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-accent">{isMix ? "Avtomatik mix" : "Pleylist"}</p>
          <h1 className="mt-1 text-3xl font-black leading-tight tracking-tight sm:text-4xl">{playlist.name}</h1>
          {playlist.description && <p className="mt-1.5 text-sm text-ink-2">{playlist.description}</p>}
          <p className="mt-1 text-xs text-ink-3">
            {tracks.length} trek · {Math.round(totalSeconds / 60)} daqiqa
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void playAll(tracks, 0)}
              disabled={tracks.length === 0}
              className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-40"
            >
              <Play size={16} fill="currentColor" /> Ijro etish
            </button>
            <button
              type="button"
              onClick={() => {
                const shuffled = [...tracks].sort(() => Math.random() - 0.5);
                void playAll(shuffled, 0);
              }}
              disabled={tracks.length === 0}
              className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-bold transition hover:border-ink-3/40 disabled:opacity-40"
            >
              <Shuffle size={16} /> Tasodifiy
            </button>
            {!isMix && playlist.visibility !== "public" && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(`${window.location.origin}/playlist/${playlist.id}`).then(() => toast("Havola nusxalandi"));
                }}
                className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-bold transition hover:border-ink-3/40"
              >
                Ulashish
              </button>
            )}
          </div>
        </div>
      </header>

      <section className="mt-7" aria-label="Treklar">
        {tracks.length === 0 ? (
          <EmptyState title="Pleylist bo'sh" description="Yoqqan treklarni pleylistga qo'shing — ular shu yerda paydo bo'ladi." action={{ label: "Qidiruv", href: "/search" }} />
        ) : (
          tracks.map((track, index) => (
            <div key={track.id} className="group/row relative">
              <TrackRow track={track} context={tracks} index={index} />
              {!isMix && (
                <button
                  type="button"
                  onClick={() => void removeFromPlaylist(playlist.id, track.id).then(() => toast("O'chirildi"))}
                  className="absolute right-12 top-1/2 hidden -translate-y-1/2 rounded-full p-2 text-ink-3 opacity-0 transition hover:text-danger group-hover/row:opacity-100 sm:block"
                  aria-label="Pleylistdan olib tashlash"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
