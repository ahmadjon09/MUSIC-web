import { t } from '../../lib/i18n';
import { Check, Plus } from 'lucide-react';
import { useLibrary } from '../../stores/library';
import { toast } from '../../stores/toast';
import { Spinner } from '../../ui/Spinner';
import { ModalBody } from '../ModalRoute';
import { MenuRow, SheetTitle, TrackSummary, useKnownTrack } from '../parts';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

/** Pick which of your playlists a track goes in. Tap again to take it out. */
export default function AddModal({ args }: ModalContentProps) {
  const id = args[0];
  const { track, loading } = useKnownTrack(id);
  const playlists = useLibrary((state) => state.playlists);
  const { replaceTop, close } = useModals();

  if (loading || !track) return <div className="grid flex-1 place-items-center p-10"><Spinner /></div>;

  return (
    <ModalBody className="px-2">
      <SheetTitle>{t("Add to playlist")}</SheetTitle>
      <TrackSummary track={track} />
      <div className="px-1 pb-2">
        <MenuRow icon={Plus} tone="accent" label={t("New playlist")} onClick={() => replaceTop('new-playlist', track.id)} />
        {playlists.length === 0 && <p className="px-3 py-4 text-[14px] text-ink-2">{t("You have no playlists yet. Make one above and this track goes straight in.")}</p>}
        <div role="group" aria-label={t("Your playlists")}>
          {playlists.map((playlist) => {
            const contains = playlist.trackIds.includes(track.id);
            return (
              <MenuRow
                key={playlist.id}
                label={playlist.name}
                hint={t("{count} tracks", { count: playlist.trackIds.length })}
                trailing={contains ? <Check size={22} className="text-accent-text" aria-label={t("Already in this playlist")} /> : undefined}
                onClick={() => {
                  if (contains) {
                    useLibrary.getState().removeFromPlaylist(playlist.id, track.id);
                    toast.info(t("Removed from {v0}", { v0: playlist.name }));
                  } else {
                    useLibrary.getState().addToPlaylist(playlist.id, track);
                    toast.success(t("Added to {v0}", { v0: playlist.name }));
                  }
                  close();
                }}
              />
            );
          })}
        </div>
      </div>
    </ModalBody>
  );
}
