import { t } from '../../lib/i18n';
import { Copy, Share2 } from 'lucide-react';
import { playlistPath, trackPath, artistPath } from '../../lib/nav';
import { toast } from '../../stores/toast';
import { Button } from '../../ui/Button';
import { ModalBody, ModalHeader } from '../ModalRoute';
import { TrackSummary, useKnownTrack } from '../parts';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Insecure contexts and some in-app browsers have no clipboard API: fall back to a selection.
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand('copy');
    } finally {
      area.remove();
    }
  }
}

/** Share a track, playlist or artist by link, with the system share sheet where there is one. */
export default function ShareModal({ args }: ModalContentProps) {
  const [id = '', type = 'track'] = args;
  const { close } = useModals();
  const { track } = useKnownTrack(type === 'track' ? id : undefined);
  const path = type === 'playlist' ? playlistPath(id) : type === 'artist' ? artistPath({ id }) : trackPath({ id });
  const url = `${window.location.origin}${path}`;
  const text = track ? `${track.title} — ${track.artist.username}` : t("Listen on Auralis");
  const canShare = typeof navigator.share === 'function';

  return (
    <>
      <ModalHeader title={t("Share")} onClose={close} />
      <ModalBody>
        {track && <TrackSummary track={track} />}
        <div className="selectable mb-4 break-all rounded-lg bg-surface-2 px-4 py-3 text-[14px] text-ink-1" aria-label={t("Link")}>
          {url}
        </div>
        <div className="flex flex-col gap-3">
          {canShare && (
            <Button
              variant="primary"
              icon={<Share2 size={20} aria-hidden />}
              onClick={async () => {
                try {
                  await navigator.share({ title: text, text, url });
                  close();
                } catch {
                  /* the listener closed the system sheet: nothing to report */
                }
              }}
            >
              {t("Share…")}</Button>
          )}
          <Button
            variant={canShare ? 'secondary' : 'primary'}
            icon={<Copy size={20} aria-hidden />}
            onClick={async () => {
              if (await copyText(url)) {
                toast.success(t("Link copied"));
                close();
              } else toast.error(t("Couldn't copy the link. Select it above instead."));
            }}
          >
            {t("Copy link")}</Button>
        </div>
      </ModalBody>
    </>
  );
}
