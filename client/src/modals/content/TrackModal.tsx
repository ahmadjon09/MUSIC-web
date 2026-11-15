import { Disc3, Heart, Image as ImageIcon, ListEnd, ListPlus, ListStart, Share2, UserRound } from 'lucide-react';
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

  if (loading) return <div className="grid flex-1 place-items-center p-10"><Spinner /></div>;
  if (!track) {
    return (
      <EmptyState title="Track not available" body="We couldn't find that track. It may have been removed." action={<button type="button" onClick={close} className="min-h-11 rounded-full bg-surface-3 px-5 font-semibold">Close</button>} />
    );
  }

  return (
    <ModalBody className="px-2 pt-1">
      <TrackSummary track={track} />
      <div role="menu" aria-label={`Options for ${track.title}`} className="px-1 pb-2">
        <MenuRow
          role="menuitem"
          icon={ListStart}
          label="Play next"
          onClick={() => {
            usePlayer.getState().addToQueue(track, 'next');
            toast.success('Playing next');
            close();
          }}
        />
        <MenuRow
          role="menuitem"
          icon={ListEnd}
          label="Add to queue"
          onClick={() => {
            usePlayer.getState().addToQueue(track, 'end');
            toast.success('Added to your queue');
            close();
          }}
        />
        <MenuRow
          role="menuitem"
          icon={Heart}
          label={liked ? 'Remove from your likes' : 'Add to your likes'}
          onClick={() => {
            const now = useLibrary.getState().toggleLike(track);
            toast.success(now ? 'Added to your likes' : 'Removed from your likes');
            close();
          }}
        />
        <MenuRow role="menuitem" icon={ListPlus} label="Add to a playlist" onClick={() => replaceTop('add', track.id)} />
        <MenuRow role="menuitem" icon={UserRound} label="Go to artist" hint={track.artist.username} onClick={() => goTo(artistPath(track.artist))} />
        <MenuRow role="menuitem" icon={Disc3} label="Go to track page" onClick={() => goTo(trackPath(track))} />
        <MenuRow role="menuitem" icon={ImageIcon} label="View cover" onClick={() => open('image', track.id)} />
        <MenuRow role="menuitem" icon={Share2} label="Share" onClick={() => replaceTop('share', track.id)} />
      </div>
    </ModalBody>
  );
}
