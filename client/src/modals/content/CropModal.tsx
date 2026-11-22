import { t } from '../../lib/i18n';
import { ImageOff, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { clampCrop, imageSize, initialCrop, WHOLE, type Crop, type Size } from '../../features/crop';
import { release, takeCrop, type CropJob } from '../../features/cropSession';
import { cn } from '../../lib/cn';
import { Button } from '../../ui/Button';
import { PhotoCropper } from '../../ui/PhotoCropper';
import { Spinner } from '../../ui/Spinner';
import { ModalHeader } from '../ModalRoute';
import type { ModalContentProps } from '../registry';
import { useModals } from '../useModals';

/**
 * Frame a picked photo before it is saved.
 *
 * Shown as a full-screen overlay (`?modal=crop.avatar` or `?modal=crop.playlist`), so
 * It replaces the standard dialog that asked for the photo. The picked image and crop
 * stay here until they are confirmed or dismissed.
 *
 * The confirm button is the only thing that writes anything: it hands the framed square
 * to the job that started the crop, which uploads it (for a profile photo) or stores it
 * (for a playlist cover).
 */
export default function CropModal({ args }: ModalContentProps) {
  const { close } = useModals();
  const purpose = args[0] === 'playlist' ? 'playlist' : 'avatar';
  const [job, setJob] = useState<CropJob | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [crop, setCrop] = useState<Crop>(WHOLE);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const claimed = useRef(false);

  // Claim the waiting file once. Taking ownership is what releases the object URL.
  useEffect(() => {
    if (claimed.current) return;
    claimed.current = true;
    const taken = takeCrop(purpose);
    if (!taken) {
      setFailed(true);
      return;
    }
    setJob(taken);
    imageSize(taken.url)
      .then((measured) => {
        setSize(measured);
        setCrop(initialCrop(measured));
      })
      .catch(() => setFailed(true));
    return () => URL.revokeObjectURL(taken.url);
  }, [purpose]);

  const title = purpose === 'playlist' ? t("Playlist cover") : t("Your photo");
  const confirmLabel = useMemo(() => (purpose === 'playlist' ? t("Use this cover") : t("Save photo")), [purpose]);

  const reset = () => {
    if (!size) return;
    setCrop(initialCrop(size));
    setProblem(null);
  };

  const confirm = async () => {
    if (!job || !size || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      await job.commit(clampCrop(crop, size));
      release();
      close();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : t("That photo couldn't be saved. Try again."));
    } finally {
      setSaving(false);
    }
  };

  if (failed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ModalHeader title={title} onClose={close} />
        <div className="grid flex-1 place-items-center px-6 pb-10 text-center">
          <div>
            <ImageOff size={40} aria-hidden className="mx-auto text-ink-2" />
            <p className="mt-4 text-[17px] font-semibold">{t("No photo to position")}</p>
            <p className="mt-1 text-[14px] leading-snug text-ink-1">
              {t("Choose a picture first, then it can be framed here.")}</p>
            <Button variant="primary" className="mt-5" onClick={close}>
              {t("Close")}</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ModalHeader title={title} onClose={close} />
      <div className="scroller min-h-0 flex-1 px-5 pb-[calc(1.25rem+var(--sab))]">
        {!job || !size ? (
          <div className="grid h-64 place-items-center" aria-busy>
            <Spinner label={t("Opening your photo")} />
          </div>
        ) : (
          <>
            <p className="mx-auto max-w-[320px] pb-4 text-center text-[13px] leading-snug text-ink-1">
              {t("Drag to move the photo, pinch or use the slider to zoom. The circle is exactly what gets saved.")}</p>
            <PhotoCropper
              src={job.url}
              image={size}
              crop={crop}
              onChange={(next) => {
                setCrop(next);
                if (problem) setProblem(null);
              }}
              label={title}
            />
            <div className="mt-4 flex items-center justify-between gap-3 text-[12px] text-ink-2">
              <span className="truncate">{job.name}</span>
              <span className="tabular-nums">
                {size.width} × {size.height}
              </span>
            </div>
            <div className="mt-1 flex justify-center">
              <button
                type="button"
                onClick={reset}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-ink-1 transition-colors hover:bg-surface-2 hover:text-ink-0"
              >
                <RotateCcw size={14} aria-hidden />
                {t("Reset")}</button>
            </div>
          </>
        )}

        {problem && (
          <p role="alert" className={cn('mt-4 rounded-lg bg-surface-2 px-3 py-2.5 text-[14px] leading-snug text-danger')}>
            {problem}
          </p>
        )}
      </div>

      <div className="flex gap-3 px-5 pb-[calc(1rem+var(--sab))] pt-2">
        <Button variant="secondary" className="flex-1" onClick={close} disabled={saving}>
          {t("Cancel")}</Button>
        <Button variant="primary" className="flex-1" onClick={() => void confirm()} disabled={!job || !size} loading={saving}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
