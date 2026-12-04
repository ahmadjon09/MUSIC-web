import { t } from '../lib/i18n';
import { ImagePlus, Pencil, Plus, Share2, Trash2, X } from 'lucide-react';
import { useMemo, useRef, type ReactNode } from 'react';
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

/**
 * The shape of a playlist page.
 *
 * On a phone everything is one column: the cover on top, the name under it, the
 * songs below. On a wide screen that leaves a very long, very empty row of
 * songs, so the page becomes two columns instead: the cover and what you can do
 * with it on the left, the name and the songs on the right. The music keeps the
 * width it needs and the page stops looking stretched.
 */
function PlaylistLayout({
  cover,
  kind,
  title,
  meta,
  description,
  controls,
  children,
}: {
  cover: ReactNode;
  /** The line above the name: "PLAYLIST", "ALBUM". */
  kind: ReactNode;
  title: ReactNode;
  /** The line under the name: who made it, how many songs, how long. */
  meta: ReactNode;
  description?: ReactNode;
  /** The play and shuffle buttons. */
  controls: ReactNode;
  /** The songs, and whatever comes after them. */
  children: ReactNode;
}) {
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] lg:items-start lg:gap-8 lg:px-6">
      <div className="flex flex-col items-center gap-4 px-4 pb-4 pt-2 text-center lg:items-stretch lg:px-0 lg:text-left">
        {cover}
        {controls}
        {description}
      </div>
      <div className="min-w-0">
        <header className="px-4 pb-3">
          <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">{kind}</p>
          <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere] md:text-[42px]">{title}</h1>
          <p className="text-[14px] text-ink-1">{meta}</p>
        </header>
        {children}
      </div>
    </div>
  );
}

/** A playlist made on this device. Its tracks are yours; the recommendations beneath are drawn from them. */
function LocalPlaylist({ id }: { id: string }) {
  const playlist = useLibrary((s) => s.playlists.find((p) => p.id === id));
  const known = useLibrary((s) => s.tracks);
  const hydrated = useLibrary((s) => s.hydrated);
  const { open, close } = useModals();
  const tracks = useMemo(() => playlistTracks(playlist, known), [playlist, known]);
  usePageTitle(playlist?.name ?? t("Playlist"));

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
        toast.success(t("Cover updated"));
        close();
      },
    });
    open('crop', 'playlist');
  };

  if (!hydrated) return <div aria-busy><DetailBar title="" fallback="/library" /></div>;
  if (!playlist) {
    return (
      <div>
        <DetailBar title={t("Playlist")} fallback="/library" />
        <EmptyState title={t("That playlist isn't here")} body={t("It may have been deleted, or it lives on another device.")} action={<Link to="/library" className={buttonClasses({ variant: 'primary' })}>{t("Open your library")}</Link>} />
      </div>
    );
  }
  const label = t("Playlist: {v0}", { v0: playlist.name });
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
              <IconButton label={playlist.cover ? t("Change cover") : t("Add a cover")} onClick={() => coverInput.current?.click()}>
                <ImagePlus size={20} aria-hidden />
              </IconButton>
              <IconButton label={t("Rename playlist")} onClick={() => open('rename', playlist.id)}>
                <Pencil size={20} aria-hidden />
              </IconButton>
              <IconButton label={t("Delete playlist")} onClick={() => open('confirm', 'delete-playlist', playlist.id)}>
                <Trash2 size={20} aria-hidden />
              </IconButton>
            </>
          }
        />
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

      <PlaylistLayout
        cover={<PlaylistCover tracks={tracks} seed={playlist.id} cover={playlist.cover} className="size-44 shrink-0 shadow-3 lg:size-[280px]" />}
        kind={t("Playlist")}
        title={playlist.name}
        meta={
          <>
            {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
            {ms > 0 && ` · ${formatLongDuration(ms)}`} {t("· on this device")}
          </>
        }
        description={
          playlist.cover ? (
            <button
              type="button"
              onClick={() => {
                useLibrary.getState().setPlaylistCover(playlist.id, null);
                toast.success(t("Back to the track covers"));
              }}
              className="inline-flex min-h-9 items-center gap-1.5 self-start rounded-full px-3 text-[13px] font-semibold text-ink-1 transition-colors hover:bg-surface-2 hover:text-ink-0"
            >
              <X size={14} aria-hidden />
              {t("Remove cover")}
            </button>
          ) : null
        }
        controls={
          <div className="w-full">
            <PlayControls tracks={tracks} label={label} href={playlistPath(playlist.id)} />
          </div>
        }
      >
        {tracks.length === 0 ? (
          <EmptyState
            title={t("Nothing here yet")}
            body={t("Add songs from anywhere with the menu on a track, or start from the suggestions below.")}
            action={<Link to="/search" className={buttonClasses({ variant: 'primary' })}>{t("Find songs")}</Link>}
          />
        ) : (
          <TrackList
            tracks={tracks}
            label={label}
            href={playlistPath(playlist.id)}
            trailing={(track) => (
              <>
                <IconButton label={t("Remove {v0} from this playlist", { v0: track.title })} onClick={() => { useLibrary.getState().removeFromPlaylist(playlist.id, track.id); toast.info(t("Removed from playlist")); }}>
                  <X size={20} aria-hidden />
                </IconButton>
                <IconButton label={t("More options for {v0}", { v0: track.title })} onClick={() => open('track', track.id)}>
                  <Ellipsis size={22} aria-hidden />
                </IconButton>
              </>
            )}
          />
        )}

        {seeds.length > 0 && (
          <section className="mt-8" aria-labelledby="suggest-title">
            <h2 id="suggest-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight">
              {t("Recommended for this playlist")}</h2>
            <p className="px-4 pb-2 text-[13px] text-ink-2">{t("Chosen from what is already in it. Tap + to add. It keeps going as you scroll.")}</p>
            <TrackQueryList
              query={picks}
              label={t("Recommended for {v0}", { v0: playlist.name })}
              href={playlistPath(playlist.id)}
              empty={{ title: t("No suggestions yet"), body: t("Add a few more songs and ideas will appear here.") }}
              trailing={(track: Track) => (
                <>
                  <IconButton label={t("Add {v0} to {v1}", { v0: track.title, v1: playlist.name })} onClick={() => { useLibrary.getState().addToPlaylist(playlist.id, track); toast.success(t("Added to {v0}", { v0: playlist.name })); }}>
                    <Plus size={22} aria-hidden />
                  </IconButton>
                  <IconButton label={t("More options for {v0}", { v0: track.title })} onClick={() => open('track', track.id)}>
                    <Ellipsis size={22} aria-hidden />
                  </IconButton>
                </>
              )}
            />
          </section>
        )}
      </PlaylistLayout>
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
  usePageTitle(playlist?.title ?? t("Playlist"));

  if (query.isError && !playlist) {
    return (
      <div>
        <DetailBar title={t("Playlist")} fallback="/search" />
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
  const label = t("Playlist: {v0}", { v0: playlist.title });
  return (
    <div>
      <PullToRefresh onRefresh={() => Promise.all([query.refetch(), related.refetch()])} />
      <div className="bg-gradient-to-b from-surface-3 to-transparent">
        <DetailBar
          title={playlist.title}
          fallback="/search"
          trailing={
            <IconButton label={t("Share")} onClick={() => open('share', playlist.id, 'playlist')}>
              <Share2 size={20} aria-hidden />
            </IconButton>
          }
        />
      </div>
      <PlaylistLayout
        cover={<Artwork art={{ small: playlist.artwork, medium: playlist.artwork, large: playlist.artwork }} seed={`playlist-${playlist.id}`} priority alt="" sizes="280px" className="size-44 shrink-0 shadow-3 lg:size-[280px]" />}
        kind={playlist.is_album ? t("Album") : t("Playlist")}
        title={playlist.title}
        meta={
          <>
            {playlist.artist.username} · {playlist.track_count} {playlist.track_count === 1 ? 'track' : 'tracks'}
            {playlist.duration_ms > 0 && ` · ${formatLongDuration(playlist.duration_ms)}`}
          </>
        }
        description={
          playlist.description.trim() ? (
            <p className="selectable max-w-prose text-[14.5px] leading-relaxed text-ink-1">{playlist.description.trim().slice(0, 600)}</p>
          ) : null
        }
        controls={
          <div className="w-full">
            <PlayControls tracks={members} label={label} href={playlistPath(playlist.id)} />
          </div>
        }
      >
        <TrackList tracks={members} label={label} href={playlistPath(playlist.id)} />

        <section className="mt-8" aria-labelledby="more-title">
          <h2 id="more-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight">
            {t("More like this playlist")}</h2>
          <p className="px-4 pb-2 text-[13px] text-ink-2">{t("It keeps going: scroll and more loads.")}</p>
          <TrackQueryList query={related} label={t("More like {v0}", { v0: playlist.title })} href={playlistPath(playlist.id)} empty={{ title: t("No more to show yet"), body: t("We could not find similar music right now.") }} footer={<p className="px-4 py-6 text-center text-[13px] text-ink-2">{t("That's everything we found.")}</p>} />
        </section>
      </PlaylistLayout>
    </div>
  );
}

export default function PlaylistPage() {
  const { id = '' } = useParams();
  return isLocalPlaylist(id) ? <LocalPlaylist id={id} /> : <CataloguePlaylist id={id.split('-')[0] ?? id} />;
}

