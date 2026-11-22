import { t } from '../../lib/i18n';
import { Artwork } from '../../ui/Artwork';
import { Spinner } from '../../ui/Spinner';
import { ModalHeader } from '../ModalRoute';
import { useKnownTrack } from '../parts';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

/** A cover at full size. Swipe down, press Back or tap the cross to leave. */
export default function ImageModal({ args }: ModalContentProps) {
  const { close } = useModals();
  const { track, loading } = useKnownTrack(args[0]);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-black text-white">
      <ModalHeader title={track?.title ?? t("Cover")} onClose={close} drag />
      <div data-drag-handle className="grid min-h-0 flex-1 touch-none place-items-center p-4 pb-[calc(var(--sab)+16px)]" style={{ touchAction: 'none' }}>
        {loading && <Spinner />}
        {track && <Artwork art={track.artwork} seed={track.id} priority alt={t("Cover: {title}", { title: track.title })} sizes="100vw" className="aspect-square max-h-full w-full max-w-[min(100%,720px)] rounded-lg" />}
      </div>
    </div>
  );
}
