"use client";

import { useEffect, useMemo, useState } from "react";
import { Heart, History, ListMusic, Search } from "lucide-react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { useLibrary } from "@/stores/library";
import { TrackRow } from "@/components/catalog/TrackRow";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageSpinner } from "@/components/ui/Spinner";
import { TileCard } from "@/components/catalog/Shelf";
import { usePlayer } from "@/stores/player";
import { A } from "@/components/A";

type Tab = "likes" | "playlists" | "history";

/** The listener's shelf: likes, playlists, history — local first, server after. */
export default function LibraryPage() {
  const [tab, setTab] = useState<Tab>("likes");
  const { likes, playlists, history, hydrated } = useLibrary();
  const playAll = usePlayer((state) => state.playAll);
  const [tracks, setTracks] = useState<Record<string, Track>>({});
  const [loading, setLoading] = useState(true);

  const ids = useMemo(() => {
    if (tab === "likes") return Object.keys(likes);
    if (tab === "history") return history.map((entry) => entry.id);
    return [];
  }, [tab, likes, history]);

  useEffect(() => {
    let cancelled = false;
    if (ids.length === 0) {
      setTracks({});
      setLoading(false);
      return;
    }
    setLoading(true);
    void api
      .lookup(ids)
      .then((list) => {
        if (cancelled) return;
        const byId: Record<string, Track> = {};
        for (const track of list.items) byId[track.id] = track;
        setTracks(byId);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ids]);

  const likedTracks = Object.keys(likes)
    .sort((a, b) => likes[b] - likes[a])
    .map((id) => tracks[id])
    .filter(Boolean);
  const historyTracks = history.map((entry) => tracks[entry.id]).filter(Boolean);

  if (!hydrated) return <PageSpinner />;

  const tabs: Array<{ id: Tab; label: string; icon: typeof Heart }> = [
    { id: "likes", label: "Yoqqanlar", icon: Heart },
    { id: "playlists", label: "Pleylistlar", icon: ListMusic },
    { id: "history", label: "Tarix", icon: History },
  ];

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 pb-10 sm:px-6">
      <h1 className="mb-4 text-2xl font-black tracking-tight">Kutubxona</h1>

      <div role="tablist" aria-label="Kutubxona bo'limlari" className="mb-6 flex gap-1.5 rounded-full border border-line bg-surface p-1">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-2 text-sm font-bold transition ${
              tab === id ? "bg-accent text-white shadow-md shadow-accent/25" : "text-ink-2 hover:text-ink"
            }`}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>

      {loading && <PageSpinner />}

      {!loading && tab === "likes" && (
        <>
          <div className="mb-4 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void playAll(likedTracks, 0)}
              disabled={likedTracks.length === 0}
              className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-white shadow-lg shadow-accent/25 transition hover:brightness-110 disabled:opacity-40"
            >
              Barchasini ijro etish
            </button>
            <A href="/search" className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-sm font-bold transition hover:border-ink-3/40">
              <Search size={14} /> Qo&apos;shiq qo&apos;shish
            </A>
          </div>
          {likedTracks.length === 0 ? (
            <EmptyState icon={Heart} title="Yoqqanlar bo'sh" description="Istalgan trek yurakchasini bosing — u shu yerda saqlanadi." action={{ label: "Reytinglar", href: "/charts" }} />
          ) : (
            likedTracks.map((track, index) => <TrackRow key={track.id} track={track} context={likedTracks} index={index} />)
          )}
        </>
      )}

      {!loading && tab === "playlists" && (
        <>
          <CreatePlaylistButton />
          {playlists.length === 0 ? (
            <div className="mt-4">
              <EmptyState icon={ListMusic} title="Pleylistlar yo'q" description="Birinchi pleylistingizni yarating yoki treklarni mavjud pleylistga qo'shing." action={{ label: "Qidiruv", href: "/search" }} />
            </div>
          ) : (
            <div className="flex flex-wrap gap-4">
              {playlists.map((playlist, index) => (
                <TileCard
                  key={playlist.id}
                  href={`/playlist/${playlist.id}`}
                  title={playlist.name}
                  subtitle={`${playlist.track_ids.length} trek`}
                  gradient={index + 3}
                />
              ))}
            </div>
          )}
        </>
      )}

      {!loading && tab === "history" && (
        <>
          {historyTracks.length === 0 ? (
            <EmptyState icon={History} title="Tarix bo'sh" description="Tinglaganlaringiz shu yerda to'planadi — mikslar ham undan oziqlanadi." action={{ label: "Musiqani boshlash", href: "/" }} />
          ) : (
            historyTracks.map((track, index) => <TrackRow key={`${track.id}-${index}`} track={track} context={historyTracks} index={index} />)
          )}
        </>
      )}
    </div>
  );
}

function CreatePlaylistButton() {
  const createPlaylist = useLibrary((state) => state.createPlaylist);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-white shadow-lg shadow-accent/25 transition hover:brightness-110"
      >
        + Yangi pleylist
      </button>
      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Yangi pleylist">
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const playlist = await createPlaylist(name);
              setName("");
              setOpen(false);
              if (playlist) window.history.pushState({}, "", `/playlist/${playlist.id}`);
              window.dispatchEvent(new PopStateEvent("popstate"));
            }}
            className="w-full max-w-sm rounded-2xl border border-line bg-elevated p-5 shadow-2xl page-enter"
          >
            <h2 className="mb-3 text-lg font-black">Yangi pleylist</h2>
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Nomi"
              className="mb-4 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none focus:border-accent"
              aria-label="Pleylist nomi"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-full px-4 py-2 text-sm font-bold text-ink-2 hover:text-ink">
                Bekor qilish
              </button>
              <button type="submit" className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-white" disabled={name.trim().length === 0}>
                Yaratish
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
