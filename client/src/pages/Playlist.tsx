import { t } from '../lib/i18n';
import { ImagePlus, Pencil, Plus, Share2, Trash2, X } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { Link, useParams } from 'react-router';
import { framedSquare } from '../features/crop';
import { startCrop } from '../features/cropSession';
import { ACCEPTED_PHOTO_TYPES, fileName, photoProblem } from '../features/photoPicker';
import { usePlaylist, usePlaylistRelated, useSeededPicks } from '../data/queries';
import { api } from '../lib/api';
import { formatLongDuration } from '../lib/format';
import { isLocalPlaylist, playlistPath } from '../lib/nav';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { playlistTracks, useLibrary } from '../stores/library';
import { toast } from '../stores/toast';
import { Artwork } from '../ui/Artwork';
import { Aura } from '../ui/Aura';
import { useArtworkAura } from '../ui/aura';
import { buttonClasses, IconButton } from '../ui/Button';
import { DetailBar } from '../ui/DetailBar';
import { usePageTitle } from '../ui/Page';
import { usePlaylistMetadata } from '../lib/seo';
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
  usePageTitle(playlist?.name ?? t("Playlist"), { noindex: true, description: t("A playlist on this device, in your Auralis library.") });

  // A handful of the playlist's own tracks (newest first) steer what is suggested for it.
  const seeds = useMemo(() => tracks.slice(-6).reverse().map((t) => t.id), [tracks]);
  const exclude = useMemo(() => (playlist?.trackIds ?? []).slice(0, 120), [playlist]);
  const picks = useSeededPicks(seeds, exclude);
  const coverInput = useRef<HTMLInputElement>(null);
  const aura = useArtworkAura(tracks[0]?.artwork, playlist?.id ?? id);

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
        // Frame locally first: that image is the cover whatever the network does next.
        // A hosted copy is a bonus (it survives a fresh browser); when the uploader is
        // unavailable the framed image is still a complete, persisted cover.
        const framed = await framedSquare(picked, crop, useAccount.getState().user ? 384 : 256);
        let cover = framed;
        if (useAccount.getState().user) {
          try {
            const blob = await (await fetch(framed)).blob();
            const uploaded = await api.uploadMediaImage(blob);
            if (uploaded.url) cover = uploaded.url;
          } catch {
            /* keep the on-device cover; nothing for the listener to fix */
          }
        }
        useLibrary.getState().setPlaylistCover(playlistId, cover);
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
      <div className="relative bg-gradient-to-b from-surface-3 to-transparent">
        <Aura color={aura} intensity={0.55} seed={playlist.id} />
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
        <header className="flex flex-col items-center gap-4 px-4 pb-4 pt-2 text-center sm:flex-row sm:items-end sm:text-left md:gap-6 md:px-6">
          <div className="relative shrink-0">
            <PlaylistCover tracks={tracks} seed={playlist.id} cover={playlist.cover} className="size-44 shadow-3" />
            <button
              type="button"
              onClick={() => coverInput.current?.click()}
              aria-label={playlist.cover ? t("Change cover") : t("Add cover")}
              title={playlist.cover ? t("Change cover") : t("Add cover")}
              className="absolute -bottom-1.5 -right-1.5 grid size-11 place-items-center rounded-full border-2 border-bg bg-accent text-accent-ink shadow-2 transition-transform hover:scale-105 active:scale-95"
            >
              <ImagePlus size={19} aria-hidden />
            </button>
          </div>
          <div className="min-w-0">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">{t("Playlist")}</p>
            <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere] md:text-[42px]">{playlist.name}</h1>
            <p className="text-[14px] text-ink-1">
              {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
              {ms > 0 && ` · ${formatLongDuration(ms)}`} {t("· on this device")}</p>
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

      <div className="flex flex-wrap items-center gap-3 px-4 pb-2 pt-1 md:px-6">
        <PlayControls tracks={tracks} label={label} href={playlistPath(playlist.id)} />
        {playlist.cover && (
          <button
            type="button"
            onClick={() => {
              useLibrary.getState().setPlaylistCover(playlist.id, null);
              toast.success(t("Back to the track covers"));
            }}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-ink-1 transition-colors hover:bg-surface-2 hover:text-ink-0"
          >
            <X size={14} aria-hidden />
            {t("Remove cover")}</button>
        )}
      </div>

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
          <h2 id="suggest-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight md:px-6">
            {t("Recommended for this playlist")}</h2>
          <p className="px-4 pb-2 text-[13px] text-ink-2 md:px-6">{t("Chosen from what is already in it. Tap + to add. It keeps going as you scroll.")}</p>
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
  const aura = useArtworkAura(members[0]?.artwork, playlist?.id ?? id);
  usePlaylistMetadata(playlist);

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
        <div className="flex flex-col items-center gap-4 px-4 pt-2 sm:flex-row sm:items-end md:gap-6 md:px-6">
          <Skeleton className="size-44 shrink-0" />
          <Skeleton className="h-8 w-48 rounded" />
        </div>
      </div>
    );
  }
  const label = t("Playlist: {v0}", { v0: playlist.title });
  return (
    <div>
      <PullToRefresh onRefresh={() => Promise.all([query.refetch(), related.refetch()])} />
      <div className="relative bg-gradient-to-b from-surface-3 to-transparent">
        <Aura color={aura} intensity={0.55} seed={playlist.id} />
        <DetailBar
          title={playlist.title}
          fallback="/search"
          trailing={
            <IconButton label={t("Share")} onClick={() => open('share', playlist.id, 'playlist')}>
              <Share2 size={20} aria-hidden />
            </IconButton>
          }
        />
        <header className="flex flex-col items-center gap-4 px-4 pb-4 pt-2 text-center sm:flex-row sm:items-end sm:text-left md:gap-6 md:px-6">
          <Artwork art={{ small: playlist.artwork, medium: playlist.artwork, large: playlist.artwork }} seed={`playlist-${playlist.id}`} priority alt="" sizes="176px" className="size-44 shrink-0 shadow-3" />
          <div className="min-w-0">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">{playlist.is_album ? t("Album") : t("Playlist")}</p>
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
          {t("More like this playlist")}</h2>
        <p className="px-4 pb-2 text-[13px] text-ink-2 md:px-6">{t("It keeps going: scroll and more loads.")}</p>
        <TrackQueryList query={related} label={t("More like {v0}", { v0: playlist.title })} href={playlistPath(playlist.id)} empty={{ title: t("No more to show yet"), body: t("We could not find similar music right now.") }} footer={<p className="px-4 py-6 text-center text-[13px] text-ink-2">{t("That's everything we found.")}</p>} />
      </section>
    </div>
  );
}

export default function PlaylistPage() {
  const { id = '' } = useParams();
  return isLocalPlaylist(id) ? <LocalPlaylist id={id} /> : <CataloguePlaylist id={id.split('-')[0] ?? id} />;
}

