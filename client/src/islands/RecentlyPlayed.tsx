/**
 * The two library-backed shelves on the home page. Rendered client-side only,
 * because the data lives in this browser. Shows designed empty states rather
 * than hiding entirely (a first-time visitor should see what the app does).
 */

import { useEffect, useState } from 'react';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import type { Track } from '../lib/types';

function MiniCard({ track, context, label }: { track: Track; context: Track[]; label: string }) {
  const playQueue = usePlayer((state) => state.playQueue);
  const playTrack = usePlayer((state) => state.playTrack);
  const isCurrent = usePlayer((state) => state.queue[state.index]?.id === track.id);
  const isPlaying = usePlayer((state) => state.isPlaying);

  return (
    <div className="group flex items-center gap-3 rounded-[10px] p-1.5 transition hover:bg-surface-2">
      <button
        type="button"
        onClick={() =>
          isCurrent
            ? usePlayer.getState().toggle()
            : context.length > 1
              ? playQueue(context, Math.max(0, context.findIndex((item) => item.id === track.id)), { label, href: '/library' })
              : playTrack(track, { label, href: '/library' })
        }
        className="relative shrink-0 overflow-hidden rounded-[8px]"
        aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
      >
        <img
          src={track.artwork.small || '/default-artwork.svg'}
          alt=""
          width={44}
          height={44}
          loading="lazy"
          className="h-11 w-11 object-cover"
          onError={(e) => {
            e.currentTarget.onerror = null;
            e.currentTarget.src = '/default-artwork.svg';
          }}
        />
        <span className="absolute inset-0 grid place-items-center bg-black/50 opacity-0 transition group-hover:opacity-100">
          <Icon name={isCurrent && isPlaying ? 'pause' : 'play'} size={14} />
        </span>
      </button>
      <div className="min-w-0">
        <p className="line-clamp-1 text-[12.5px] text-ink-0">{track.title}</p>
        <p className="line-clamp-1 text-[11px] text-ink-2">
          {track.artist.username} · {formatDuration(track.duration_ms)}
        </p>
      </div>
    </div>
  );
}

export default function RecentlyPlayed() {
  const [hydrated, setHydrated] = useState(false);
  const history = useLibrary((state) => state.history);
  const liked = useLibrary((state) => state.liked);
  const tracks = useLibrary((state) => state.tracks);

  useEffect(() => {
    useLibrary.getState().hydrate();
    setHydrated(true);
    const unsubscribe = useLibrary.subscribe(() => setHydrated(true));
    return unsubscribe;
  }, []);

  if (!hydrated) {
    return (
      <section className="mb-10" aria-busy="true" aria-label="Your library">
        <div className="mb-3 h-5 w-40 rounded skeleton" />
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 p-1.5">
              <div className="skeleton h-11 w-11 rounded-[8px]" />
              <div className="flex-1 space-y-1.5">
                <div className="skeleton h-3 w-3/4" />
                <div className="skeleton h-2.5 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  const recentTracks = history
    .map((entry) => tracks[entry.id])
    .filter((track): track is Track => Boolean(track))
    .slice(0, 8);
  const likedTracks = Object.values(liked).slice(0, 8);

  if (recentTracks.length === 0 && likedTracks.length === 0) {
    return (
      <section className="mb-10 rounded-[14px] border border-dashed border-line bg-surface-1/50 px-5 py-6" aria-label="Get started">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-medium">Nothing here yet — and that is the point</h2>
            <p className="mt-1 max-w-[62ch] text-[12.5px] leading-relaxed text-ink-2">
              Play something and it will show up here, along with everything you like. All of it stays in this
              browser; there is no account.
            </p>
          </div>
          <a
            href="/charts"
            className="inline-flex items-center gap-2 rounded-full bg-accent px-3.5 py-2 text-[12.5px] font-semibold text-[var(--color-accent-ink)]"
          >
            <Icon name="charts" size={14} /> Start with the charts
          </a>
        </div>
      </section>
    );
  }

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      {recentTracks.length > 0 && (
        <section aria-labelledby="recent-heading">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 id="recent-heading" className="text-[15px] font-semibold">Recently played</h2>
            <a href="/library#history" className="text-[11.5px] text-ink-2 hover:text-ink-0">History</a>
          </div>
          <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
            {recentTracks.map((track) => (
              <MiniCard key={`recent-${track.id}`} track={track} context={recentTracks} label="Recently played" />
            ))}
          </div>
        </section>
      )}
      {likedTracks.length > 0 && (
        <section aria-labelledby="liked-heading">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 id="liked-heading" className="text-[15px] font-semibold">
              Your likes <span className="text-[12px] font-normal text-ink-2 nums">({Object.keys(liked).length})</span>
            </h2>
            <a href="/library" className="text-[11.5px] text-ink-2 hover:text-ink-0">Library</a>
          </div>
          <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
            {likedTracks.map((track) => (
              <MiniCard key={`liked-${track.id}`} track={track} context={likedTracks} label="Your likes" />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
