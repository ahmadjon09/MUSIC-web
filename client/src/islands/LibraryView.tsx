/**
 * The library page body: likes, playlists and history, plus export/import.
 *
 * All three tabs read from the same zustand store, which persists to
 * localStorage. Nothing here calls the network for library data — a track is
 * remembered the moment it is liked or played, so the page works offline.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { formatCount, formatDuration, formatRelativeDate } from '../lib/format';
import { Icon } from './Icon';
import type { Track } from '../lib/types';

type Tab = 'likes' | 'playlists' | 'history';

const TABS: { key: Tab; label: string }[] = [
  { key: 'likes', label: 'Likes' },
  { key: 'playlists', label: 'Playlists' },
  { key: 'history', label: 'History' },
];

function TrackList({
  tracks,
  label,
  href,
  emptyTitle,
  emptyBody,
  emptyIcon,
}: {
  tracks: Track[];
  label: string;
  href: string;
  emptyTitle: string;
  emptyBody: string;
  emptyIcon: string;
}) {
  const playQueue = usePlayer((state) => state.playQueue);
  const playTrack = usePlayer((state) => state.playTrack);
  const currentId = usePlayer((state) => state.queue[state.index]?.id);

  if (tracks.length === 0) {
    return (
      <div className="rounded-[14px] border border-dashed border-line bg-surface-1/40 px-5 py-12 text-center">
        <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-ink-2">
          <Icon name={emptyIcon} size={18} />
        </div>
        <p className="text-[14.5px] font-medium">{emptyTitle}</p>
        <p className="mx-auto mt-1 max-w-[46ch] text-[12.5px] leading-relaxed text-ink-2">{emptyBody}</p>
        <a
          href="/charts"
          className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-1 transition hover:border-line-strong hover:text-ink-0"
        >
          Find something <Icon name="chevron-right" size={12} />
        </a>
      </div>
    );
  }

  return (
    <ol className="overflow-hidden rounded-[12px] border border-line bg-surface-1">
      {tracks.map((track, index) => {
        const isCurrent = track.id === currentId;
        return (
          <li
            key={`${label}-${track.id}-${index}`}
            className={`group flex items-center gap-3 px-3 py-2 transition ${isCurrent ? 'bg-accent/5' : 'hover:bg-surface-2'}`}
          >
            <button
              type="button"
              onClick={() =>
                isCurrent
                  ? usePlayer.getState().toggle()
                  : tracks.length > 1
                    ? playQueue(tracks, index, { label, href })
                    : playTrack(track, { label, href })
              }
              aria-label={`Play ${track.title}`}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-2 transition group-hover:bg-surface-3 group-hover:text-ink-0"
            >
              <Icon name={isCurrent ? 'pause' : 'play'} size={13} />
            </button>

            <img
              src={track.artwork.small || '/default-artwork.svg'}
              alt=""
              width="40"
              height="40"
              loading="lazy"
              className="h-10 w-10 shrink-0 rounded-[6px] object-cover"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/default-artwork.svg';
              }}
            />

            <a href={`/track/${track.id}`} className="min-w-0 flex-1">
              <span className={`block truncate text-[13.5px] ${isCurrent ? 'text-accent' : 'text-ink-0'}`}>
                {track.title}
              </span>
              <span className="block truncate text-[12px] text-ink-2">{track.artist.username}</span>
            </a>

            <span className="hidden text-right text-[12px] text-ink-2 nums sm:block">
              {formatDuration(track.duration_ms)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function LibraryView() {
  const [tab, setTab] = useState<Tab>('likes');
  const [hydrated, setHydrated] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const liked = useLibrary((state) => state.liked);
  const playlists = useLibrary((state) => state.playlists);
  const history = useLibrary((state) => state.history);
  const tracks = useLibrary((state) => state.tracks);

  const likes = useMemo(() => Object.values(liked), [liked]);
  const historyTracks = useMemo(
    () => history.map((entry) => tracks[entry.id]).filter((t): t is Track => Boolean(t)),
    [history, tracks],
  );

  useEffect(() => {
    useLibrary.getState().hydrate();
    setHydrated(true);
  }, []);

  const flash = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 2600);
  };

  const counts: Record<Tab, number> = {
    likes: likes.length,
    playlists: playlists.length,
    history: historyTracks.length,
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Library sections" className="flex gap-1.5">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              aria-current={tab === item.key ? 'page' : undefined}
              className={`rounded-full border px-3.5 py-1.5 text-[12.5px] transition ${
                tab === item.key
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-line text-ink-1 hover:border-line-strong hover:text-ink-0'
              }`}
            >
              {item.label} <span className="nums text-ink-2">{hydrated ? counts[item.key] : '—'}</span>
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const blob = new Blob([useLibrary.getState().exportJson()], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = `auralis-library-${new Date().toISOString().slice(0, 10)}.json`;
              anchor.click();
              URL.revokeObjectURL(url);
              flash('Library exported');
            }}
            className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-1 transition hover:border-line-strong hover:text-ink-0"
          >
            Export
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-1 transition hover:border-line-strong hover:text-ink-0"
          >
            Import
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              const text = await file.text();
              const result = useLibrary.getState().importJson(text);
              flash(`Imported ${result.likes} likes, ${result.playlists} playlists, ${result.history} history entries`);
              event.target.value = '';
            }}
          />
        </div>
      </div>

      <p aria-live="polite" className={`mb-3 text-[12px] text-accent ${notice ? '' : 'sr-only'}`}>
        {notice}
      </p>

      {!hydrated ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 rounded-[10px] p-2">
              <div className="skeleton h-10 w-10 rounded-[6px]" />
              <div className="flex-1 space-y-1.5">
                <div className="skeleton h-3 w-1/3" />
                <div className="skeleton h-2.5 w-1/5" />
              </div>
            </div>
          ))}
        </div>
      ) : tab === 'likes' ? (
        <TrackList
          tracks={likes}
          label="Your likes"
          href="/library"
          emptyTitle="No likes yet"
          emptyBody="Press the heart on any track and it lands here, stored in this browser."
          emptyIcon="heart"
        />
      ) : tab === 'playlists' ? (
        <Playlists />
      ) : (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[12px] text-ink-2">
              {historyTracks.length > 0
                ? `Last played: ${formatRelativeDate(new Date(history[0]?.at ?? Date.now()).toISOString())}`
                : 'Nothing played yet'}
            </p>
            {historyTracks.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  useLibrary.getState().clearHistory();
                  flash('History cleared');
                }}
                className="text-[12px] text-ink-2 transition hover:text-ink-0"
              >
                Clear history
              </button>
            )}
          </div>
          <TrackList
            tracks={historyTracks}
            label="History"
            href="/library"
            emptyTitle="Nothing played yet"
            emptyBody="Tracks you play show up here, newest first, so you can find that thing from twenty minutes ago."
            emptyIcon="clock"
          />
          {historyTracks.length > 0 && (
            <p className="mt-3 text-[11.5px] text-ink-2">
              Keeping {formatCount(history.length)} of the most recent plays in this browser.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Playlists() {
  const playlists = useLibrary((state) => state.playlists);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);

  const create = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    useLibrary.getState().createPlaylist(trimmed);
    setName('');
  };

  return (
    <div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
        className="mb-4 flex gap-2"
      >
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="New playlist name"
          maxLength={80}
          aria-label="New playlist name"
          className="h-10 flex-1 rounded-[10px] border border-line bg-surface-1 px-3 text-[13.5px] text-ink-0 placeholder:text-ink-2 focus:border-line-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        />
        <button
          type="submit"
          disabled={!name.trim()}
          className="h-10 shrink-0 rounded-[10px] bg-accent px-4 text-[13px] font-semibold text-[var(--color-accent-ink)] transition hover:brightness-105 disabled:opacity-50"
        >
          <Icon name="plus" size={13} />
        </button>
      </form>

      {playlists.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-line bg-surface-1/40 px-5 py-12 text-center">
          <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-ink-2">
            <Icon name="library" size={18} />
          </div>
          <p className="text-[14.5px] font-medium">No playlists yet</p>
          <p className="mx-auto mt-1 max-w-[46ch] text-[12.5px] leading-relaxed text-ink-2">
            Playlists are just lists of track ids in this browser. Make one above, then add tracks from any row menu.
          </p>
        </div>
      ) : (
        <ul className="space-y-2.5">
          {playlists.map((playlist) => (
            <li key={playlist.id} className="rounded-[12px] border border-line bg-surface-1 p-3.5">
              <div className="flex items-center justify-between gap-3">
                {renaming === playlist.id ? (
                  <input
                    autoFocus
                    defaultValue={playlist.name}
                    onBlur={(event) => {
                      useLibrary.getState().renamePlaylist(playlist.id, event.target.value.trim() || playlist.name);
                      setRenaming(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') setRenaming(null);
                    }}
                    className="h-8 flex-1 rounded-[8px] border border-line bg-surface-2 px-2 text-[13.5px] text-ink-0 focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setRenaming(playlist.id)}
                    className="min-w-0 flex-1 text-left text-[14px] font-medium text-ink-0 hover:text-accent"
                  >
                    {playlist.name}
                    <span className="ml-2 text-[12px] font-normal text-ink-2 nums">{playlist.trackIds.length} tracks</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    useLibrary.getState().deletePlaylist(playlist.id);
                  }}
                  aria-label={`Delete ${playlist.name}`}
                  className="grid h-8 w-8 place-items-center rounded-full text-ink-2 transition hover:bg-surface-3 hover:text-ink-0"
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
              {playlist.trackIds.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {playlist.trackIds.slice(0, 6).map((trackId) => {
                    const track = useLibrary.getState().tracks[trackId];
                    return (
                      <a
                        key={trackId}
                        href={`/track/${trackId}`}
                        className="max-w-[220px] truncate rounded-full bg-surface-2 px-2.5 py-1 text-[11.5px] text-ink-1 hover:text-ink-0"
                      >
                        {track?.title ?? `Track ${trackId}`}
                      </a>
                    );
                  })}
                  {playlist.trackIds.length > 6 && (
                    <span className="rounded-full px-2 py-1 text-[11.5px] text-ink-2">
                      +{playlist.trackIds.length - 6} more
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
