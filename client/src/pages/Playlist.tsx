import { ImagePlus, Pencil, Plus, Share2, Trash2, X } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { Link, useParams } from 'react-router';
import { framedSquare } from '../features/crop';
import { startCrop } from '../features/cropSession';
import { ACCEPTED_PHOTO_TYPES, fileName, photoProblem } from '../features/photoPicker';
import { usePlaylist, usePlaylistRelated, useSeededPicks } from '../data/queries';
import { formatLongDuration } from '../lib/format';
import { isLocalPlaylist, playlistPath } from '../lib/nav';
import { useModals } from '../modals/useModals';
import { playlistTracks, useLibrary } from '../stores/library';
import { toast } from '../stores/toast';
import { Artwork } from '../ui/Artwork';
import { buttonClasses, IconButton } from '../ui/Button';
import { DetailBar } from '../ui/DetailBar';
import { usePageTitle } from '../ui/Page';
import { PlayControls } from '../ui/PlayControls';
import { PlaylistCover } from '../ui/PlaylistCover';
import { PullToRefresh } from '../ui/PullToRefresh';
import { EmptyState, ErrorState } from '../ui/States';
import { Skeleton } from '../ui/Spinner';
import { TrackList, TrackQueryList } from '../ui/TrackList';
import type { Track } from '../lib/types';
import { Ellipsis } from 'lucide-react';

/** A playlist made on this device. Its tracks are yours; the recommendations beneath are drawn from them. */
function LocalPlaylist({ id }: { id: string }) {
  const playlist = useLibrary((s) => s.playlists.find((p) => p.id === id));
  const known = useLibrary((s) => s.tracks);
  const hydrated = useLibrary((s) => s.hydrated);
  const { open, close } = useModals();
  const tracks = useMemo(() => playlistTracks(playlist, known), [playlist, known]);
  usePageTitle(playlist?.name ?? 'Playlist');

  // A handful of the playlist's own tracks (newest first) steer what is suggested for it.
  const seeds = useMemo(() => tracks.slice(-6).reverse().map((t) => t.id), [tracks]);
  const exclude = useMemo(() => (playlist?.trackIds ?? []).slice(0, 120), [playlist]);
  const picks = useSeededPicks(seeds, exclude);
  const coverInput = useRef<HTMLInputElement>(null);

  const pickCover = (picked: File | undefined) => {
    if (coverInput.current) coverInput.current.value = '';
    if (!picked) return;
    const refused = photoProblem(picked);
    if (refused) {
      toast.error(refused);
      return;
    }
    const playlistId = id;
    startCrop({
      purpose: 'playlist',
      name: fileName(picked),
      file: picked,
      playlistId,
      commit: async (crop) => {
        const framed = await framedSquare(picked, crop);
        useLibrary.getState().setPlaylistCover(playlistId, framed);
        toast.success('Cover updated');
        close();
      },
    });
    open('crop', 'playlist');
  };

  if (!hydrated) return <div aria-busy><DetailBar title="" fallback="/library" /></div>;
  if (!playlist) {
    return (
      <div>
        <DetailBar title="Playlist" fallback="/library" />
        <EmptyState title="That playlist isn't here" body="It may have been deleted, or it lives on another device." action={<Link to="/library" className={buttonClasses({ variant: 'primary' })}>Open your library</Link>} />
      </div>
    );
  }
  const label = `Playlist: ${playlist.name}`;
  const ms = tracks.reduce((sum, t) => sum + t.duration_ms, 0);
  return (
    <div>
      <PullToRefresh onRefresh={() => picks.refetch()} />
      <div className="bg-gradient-to-b from-surface-3 to-transparent">
        <DetailBar
          title={playlist.name}
          fallback="/library"
          trailing={
            <>
              <IconButton label={playlist.cover ? 'Change cover' : 'Add a cover'} onClick={() => coverInput.current?.click()}>
                <ImagePlus size={20} aria-hidden />
              </IconButton>
              <IconButton label="Rename playlist" onClick={() => open('rename', playlist.id)}>
                <Pencil size={20} aria-hidden />
              </IconButton>
              <IconButton label="Delete playlist" onClick={() => open('confirm', 'delete-playlist', playlist.id)}>
                <Trash2 size={20} aria-hidden />
              </IconButton>
            </>
          }
        />
        <header className="flex flex-col items-center gap-4 px-4 pb-4 pt-2 text-center sm:flex-row sm:text-left md:px-6">
          <PlaylistCover tracks={tracks} seed={playlist.id} cover={playlist.cover} className="size-44 shrink-0 shadow-3" />
          <div className="min-w-0">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">Playlist</p>
            <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere] md:text-[42px]">{playlist.name}</h1>
            <p className="text-[14px] text-ink-1">
              {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
              {ms > 0 && ` · ${formatLongDuration(ms)}`} · on this device
            </p>
          </div>
        </header>
      </div>

      <input
        ref={coverInput}
        type="file"
        accept={ACCEPTED_PHOTO_TYPES}
        data-testid="cover-input"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => pickCover(event.target.files?.[0])}
      />
      {playlist.cover && (
        <div className="px-4 pb-1 md:px-6">
          <button
            type="button"
            onClick={() => {
              useLibrary.getState().setPlaylistCover(playlist.id, null);
              toast.success('Back to the track covers');
            }}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-ink-1 transition-colors hover:bg-surface-2 hover:text-ink-0"
          >
            <X size={14} aria-hidden />
            Remove cover
          </button>
        </div>
      )}

      <div className="px-4 pb-2 pt-1 md:px-6">
        <PlayControls tracks={tracks} label={label} href={playlistPath(playlist.id)} />
      </div>

      {tracks.length === 0 ? (
        <EmptyState
          title="Nothing here yet"
          body="Add songs from anywhere with the menu on a track, or start from the suggestions below."
          action={<Link to="/search" className={buttonClasses({ variant: 'primary' })}>Find songs</Link>}
        />
      ) : (
        <TrackList
          tracks={tracks}
          label={label}
          href={playlistPath(playlist.id)}
          trailing={(track) => (
            <>
              <IconButton label={`Remove ${track.title} from this playlist`} onClick={() => { useLibrary.getState().removeFromPlaylist(playlist.id, track.id); toast.info('Removed from playlist'); }}>
                <X size={20} aria-hidden />
              </IconButton>
              <IconButton label={`More options for ${track.title}`} onClick={() => open('track', track.id)}>
                <Ellipsis size={22} aria-hidden />
              </IconButton>
            </>
          )}
        />
      )}

      {seeds.length > 0 && (
        <section className="mt-8" aria-labelledby="suggest-title">
          <h2 id="suggest-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight md:px-6">
            Recommended for this playlist
          </h2>
          <p className="px-4 pb-2 text-[13px] text-ink-2 md:px-6">Chosen from what is already in it. Tap + to add. It keeps going as you scroll.</p>
          <TrackQueryList
            query={picks}
            label={`Recommended for ${playlist.name}`}
            href={playlistPath(playlist.id)}
            empty={{ title: 'No suggestions yet', body: 'Add a few more songs and ideas will appear here.' }}
            trailing={(track: Track) => (
              <>
                <IconButton label={`Add ${track.title} to ${playlist.name}`} onClick={() => { useLibrary.getState().addToPlaylist(playlist.id, track); toast.success(`Added to ${playlist.name}`); }}>
                  <Plus size={22} aria-hidden />
                </IconButton>
                <IconButton label={`More options for ${track.title}`} onClick={() => open('track', track.id)}>
                  <Ellipsis size={22} aria-hidden />
                </IconButton>
              </>
            )}
          />
        </section>
      )}
    </div>
  );
}

/** A playlist from the catalogue, with the deep list of music that goes with it beneath. */
function CataloguePlaylist({ id }: { id: string }) {
  const query = usePlaylist(id);
  const related = usePlaylistRelated(id);
  const playlist = query.data;
  const { open } = useModals();
  const members = useMemo<Track[]>(() => playlist?.tracks ?? [], [playlist]);
  usePageTitle(playlist?.title ?? 'Playlist');

  if (query.isError && !playlist) {
    return (
      <div>
        <DetailBar title="Playlist" fallback="/search" />
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }
  if (!playlist) {
    return (
      <div aria-busy>
        <DetailBar title="" fallback="/search" />
        <div className="flex flex-col items-center gap-4 px-4 pt-2">
          <Skeleton className="size-44" />
          <Skeleton className="h-8 w-48 rounded" />
        </div>
      </div>
    );
  }
  const label = `Playlist: ${playlist.title}`;
  return (
    <div>
      <PullToRefresh onRefresh={() => Promise.all([query.refetch(), related.refetch()])} />
      <div className="bg-gradient-to-b from-surface-3 to-transparent">
        <DetailBar
          title={playlist.title}
          fallback="/search"
          trailing={
            <IconButton label="Share" onClick={() => open('share', playlist.id, 'playlist')}>
              <Share2 size={20} aria-hidden />
            </IconButton>
          }
        />
        <header className="flex flex-col items-center gap-4 px-4 pb-4 pt-2 text-center sm:flex-row sm:text-left md:px-6">
          <Artwork art={{ small: playlist.artwork, medium: playlist.artwork, large: playlist.artwork }} seed={`playlist-${playlist.id}`} priority alt="" sizes="176px" className="size-44 shrink-0 shadow-3" />
          <div className="min-w-0">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">{playlist.is_album ? 'Album' : 'Playlist'}</p>
            <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere] md:text-[42px]">{playlist.title}</h1>
            <p className="text-[14px] text-ink-1">
              {playlist.artist.username} · {playlist.track_count} {playlist.track_count === 1 ? 'track' : 'tracks'}
              {playlist.duration_ms > 0 && ` · ${formatLongDuration(playlist.duration_ms)}`}
            </p>
          </div>
        </header>
      </div>
      {playlist.description.trim() && <p className="selectable max-w-prose px-4 pb-2 text-[14.5px] leading-relaxed text-ink-1 md:px-6">{playlist.description.trim().slice(0, 600)}</p>}
      <div className="px-4 pb-2 pt-1 md:px-6">
        <PlayControls tracks={members} label={label} href={playlistPath(playlist.id)} />
      </div>
      <TrackList tracks={members} label={label} href={playlistPath(playlist.id)} />

      <section className="mt-8" aria-labelledby="more-title">
        <h2 id="more-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight md:px-6">
          More like this playlist
        </h2>
        <p className="px-4 pb-2 text-[13px] text-ink-2 md:px-6">It keeps going: scroll and more loads.</p>
        <TrackQueryList query={related} label={`More like ${playlist.title}`} href={playlistPath(playlist.id)} empty={{ title: 'No more to show yet', body: 'We could not find similar music right now.' }} footer={<p className="px-4 py-6 text-center text-[13px] text-ink-2">That&apos;s everything we found.</p>} />
      </section>
    </div>
  );
}

export default function PlaylistPage() {
  const { id = '' } = useParams();
  return isLocalPlaylist(id) ? <LocalPlaylist id={id} /> : <CataloguePlaylist id={id.split('-')[0] ?? id} />;
}

