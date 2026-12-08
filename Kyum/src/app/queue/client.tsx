"use client";

import { TrackRow } from "@/components/catalog/TrackRow";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePlayer } from "@/stores/player";

/** The queue as a page: reorder-by-hand is a later stage; playback order is now. */
export default function QueuePage() {
  const { queue, index, clear } = usePlayer();

  if (queue.length === 0) {
    return (
      <div className="page-enter px-4 pt-6 sm:px-6">
        <h1 className="mb-4 text-2xl font-black tracking-tight">Navbat</h1>
        <EmptyState title="Navbat bo'sh" description="Istalgan trekni ijro eting — navbat shu yerda ko'rinadi." action={{ label: "Reytinglarga o'tish", href: "/charts" }} />
      </div>
    );
  }

  const current = queue.slice(index);
  const played = queue.slice(0, index);

  return (
    <div className="page-enter mx-auto max-w-3xl px-4 pt-6 sm:px-6">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-black tracking-tight">Navbat</h1>
          <p className="text-xs text-ink-3">{queue.length} trek · keyingisi avtomatik</p>
        </div>
        <button
          type="button"
          onClick={clear}
          className="rounded-full border border-line px-3.5 py-1.5 text-xs font-bold text-ink-2 transition hover:border-danger hover:text-danger"
        >
          Tozalash
        </button>
      </div>

      {played.length > 0 && (
        <section aria-label="O'ynatilgan" className="mb-6">
          <h2 className="mb-1 px-2 text-xs font-bold uppercase tracking-wider text-ink-3">O&apos;ynatilgan</h2>
          <div className="opacity-50">
            {played.map((track, i) => (
              <TrackRow key={`${track.id}-${i}`} track={track} context={played} index={i} />
            ))}
          </div>
        </section>
      )}

      <section aria-label="Keyingi">
        <h2 className="mb-1 px-2 text-xs font-bold uppercase tracking-wider text-ink-3">Keyingi</h2>
        {current.map((track, i) => (
          <TrackRow key={`${track.id}-${i}`} track={track} context={current} index={i} />
        ))}
      </section>
    </div>
  );
}
