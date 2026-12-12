import { t } from '../../lib/i18n';
import { Disc3, Download, Heart, Image as ImageIcon, ListEnd, ListPlus, ListStart, Share2, UserRound } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { downloadState, downloadTrack, subscribeDownloads } from '../../lib/download';
import { artistPath, trackPath } from '../../lib/nav';
import { useLibrary } from '../../stores/library';
import { usePlayer } from '../../stores/player';
import { toast } from '../../stores/toast';
import { Spinner } from '../../ui/Spinner';
import { EmptyState } from '../../ui/States';
import { ModalBody } from '../ModalRoute';
import { MenuRow, TrackSummary, useKnownTrack } from '../parts';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

/** What can be done with one track, as a sheet. */
export default function TrackModal({ args }: ModalContentProps) {
  const id = args[0];
  const { track, loading } = useKnownTrack(id);
  const { replaceTop, open, goTo, close } = useModals();
  const liked = useLibrary((state) => Boolean(id && state.liked[id]));
  // Subscribed, not read once: the row has to become "Saving…" and then say it worked.
  const saving = useSyncExternalStore(
    (notify) => subscribeDownloads((trackId) => (trackId === id ? notify() : undefined)),
    () => downloadState(id ?? ''),
    () => 'idle' as const,
  );

  if (loading) return <div className="grid flex-1 place-items-center p-10"><Spinner /></div>;
  if (!track) {
    return (
      <EmptyState title={t("Track not available")} body={t("We couldn't find that track. It may have been removed.")} action={<button type="button" onClick={close} className="min-h-11 rounded-full bg-surface-3 px-5 font-semibold">{t("Close")}</button>} />
    );
  }

  return (
    <ModalBody className="px-2 pt-1">
      <TrackSummary track={track} />
      <div role="menu" aria-label={t("Options for {v0}", { v0: track.title })} className="px-1 pb-2">
        <MenuRow
          role="menuitem"
          icon={ListStart}
          label={t("Play next")}
          onClick={() => {
            usePlayer.getState().addToQueue(track, 'next');
            toast.success(t("Playing next"));
            close();
          }}
        />
        <MenuRow
          role="menuitem"
          icon={ListEnd}
          label={t("Add to queue")}
          onClick={() => {
            usePlayer.getState().addToQueue(track, 'end');
            toast.success(t("Added to your queue"));
            close();
          }}
        />
        <MenuRow
          role="menuitem"
          icon={Heart}
          label={liked ? t("Remove from your likes") : t("Add to your likes")}
          onClick={() => {
            const now = useLibrary.getState().toggleLike(track);
            toast.success(now ? t("Added to your likes") : t("Removed from your likes"));
            close();
          }}
        />
        <MenuRow role="menuitem" icon={ListPlus} label={t("Add to a playlist")} onClick={() => replaceTop('add', track.id)} />
        <MenuRow role="menuitem" icon={UserRound} label={t("Go to artist")} hint={track.artist.username} onClick={() => goTo(artistPath(track.artist))} />
        <MenuRow role="menuitem" icon={Disc3} label={t("Go to track page")} onClick={() => goTo(trackPath(track))} />
        <MenuRow
          role="menuitem"
          icon={Download}
          label={saving === 'saved' ? t("Saved to this device") : t("Download")}
          hint={saving === 'starting' ? t("Starting…") : t("MP3 file")}
          disabled={saving === 'starting'}
          onClick={() => {
            void downloadTrack({ track }).then((ok) => {
              if (ok) toast.success(t("Downloading {v0}", { v0: track.title }));
              else toast.error(t("That download could not start. Try again."));
            });
          }}
        />
        <MenuRow role="menuitem" icon={ImageIcon} label={t("View cover")} onClick={() => open('image', track.id)} />
        <MenuRow role="menuitem" icon={Share2} label={t("Share")} onClick={() => replaceTop('share', track.id)} />
      </div>
    </ModalBody>
  );
}
