"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { A as Link } from "@/components/A";
import { Search as SearchIcon, X } from "lucide-react";
import { api } from "@/lib/api";
import type { Artist, Playlist, Track } from "@/lib/types";
import { TrackRow } from "@/components/catalog/TrackRow";
import { PageSpinner } from "@/components/ui/Spinner";
import { useLibrary } from "@/stores/library";

/** Search: instant results, three kinds, one box — the flow every listener knows. */
function SearchInner() {
  const params = useSearchParams();
  const router = useRouter();
  const initial = params.get("q") ?? "";
  const [query, setQuery] = useState(initial);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recordSearch = useLibrary((state) => state.recordSearch);
  const searches = useLibrary((state) => state.searches);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const run = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
      if (trimmed.length < 2) {
        setTracks([]);
        setArtists([]);
        setPlaylists([]);
        setError(null);
        return;
      }
      debounceRef.current = setTimeout(async () => {
        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(true);
        setError(null);
        try {
          const [foundTracks, foundArtists, foundPlaylists] = await Promise.all([
            api.searchTracks(trimmed, null, 24, controller.signal),
            api.searchArtists(trimmed, null, 8).catch(() => ({ items: [] })),
            api.searchPlaylists(trimmed, null, 8).catch(() => ({ items: [] })),
          ]);
          if (controller.signal.aborted) return;
          setTracks(foundTracks.items);
          setArtists(foundArtists.items);
          setPlaylists(foundPlaylists.items);
          recordSearch(trimmed);
        } catch (err) {
          if ((err as Error).name !== "AbortError") setError("Qidiruv vaqtincha ishlamayapti.");
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }, 220);
    },
    [recordSearch],
  );

  useEffect(() => {
    setQuery(initial);
    if (initial) run(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);

  const submit = (value: string) => {
    router.replace(`/search?q=${encodeURIComponent(value)}`);
    run(value);
  };

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 sm:px-6">
      <h1 className="mb-4 text-2xl font-black tracking-tight">Qidiruv</h1>

      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          submit(query);
        }}
        className="mb-6 flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2.5 shadow-card focus-within:border-accent/60"
      >
        <SearchIcon size={17} className="shrink-0 text-ink-3" aria-hidden />
        <input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            run(event.target.value);
          }}
          placeholder="Qo'shiq, ijrochi, pleylist…"
          className="min-w-0 flex-1 bg-transparent text-sm font-medium outline-none placeholder:text-ink-3"
          aria-label="Qidiruv so'rovi"
        />
        {query && (
          <button type="button" onClick={() => submit("")} className="grid size-7 place-items-center rounded-full text-ink-3 hover:bg-surface-hover" aria-label="Tozalash">
            <X size={15} />
          </button>
        )}
      </form>

      {query.trim().length < 2 && (
        <section aria-label="So&apos;nggi qidiruvlar">
          <h2 className="mb-2 text-sm font-bold text-ink-3">So&apos;nggi qidiruvlar</h2>
          <div className="flex flex-wrap gap-2">
            {searches.length === 0 && <p className="text-sm text-ink-3">Hozircha tarix yo&apos;q.</p>}
            {searches.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => submit(term)}
                className="rounded-full border border-line bg-surface px-3.5 py-1.5 text-sm font-medium text-ink-2 transition hover:border-accent/50 hover:text-ink"
              >
                {term}
              </button>
            ))}
          </div>
        </section>
      )}

      {loading && <PageSpinner />}
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}

      {!loading && query.trim().length >= 2 && (
        <div className="flex flex-col gap-7">
          {artists.length > 0 && (
            <section aria-label="Ijrochilar">
              <h2 className="mb-2 text-sm font-bold text-ink-3">Ijrochilar</h2>
              <div className="flex flex-wrap gap-3">
                {artists.map((artist) => (
                  <Link key={artist.id} href={`/artist/${artist.id}`} className="group flex w-36 flex-col items-center gap-2 rounded-2xl p-3 text-center transition hover:bg-surface-hover">
                    {artist.image_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={artist.image_url} alt="" className="size-20 rounded-full object-cover shadow-card" loading="lazy" />
                    ) : (
                      <span className="grid size-20 place-items-center rounded-full bg-gradient-to-br from-accent to-accent-2 text-2xl font-black text-white">
                        {artist.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <span className="line-clamp-2 text-xs font-semibold">{artist.name}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {playlists.length > 0 && (
            <section aria-label="Pleylistlar">
              <h2 className="mb-2 text-sm font-bold text-ink-3">Pleylistlar</h2>
              <div className="flex flex-wrap gap-3">
                {playlists.map((playlist) => (
                  <Link key={playlist.id} href={`/playlist/${playlist.id}`} className="group w-36">
                    <span className="mb-1.5 block aspect-square rounded-2xl bg-gradient-to-br from-accent/70 to-accent-2/70 shadow-card transition group-hover:scale-[1.02]" />
                    <span className="block truncate text-sm font-semibold">{playlist.name}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <section aria-label="Treklar">
            <h2 className="mb-2 text-sm font-bold text-ink-3">Treklar</h2>
            {tracks.length === 0 && <p className="text-sm text-ink-3">Hech narsa topilmadi — boshqa so&apos;roz bilan urinib ko&apos;ring.</p>}
            <div className="-mx-2">
              {tracks.map((track, index) => (
                <TrackRow key={track.id} track={track} context={tracks} index={index} />
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <SearchInner />
    </Suspense>
  );
}
