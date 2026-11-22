import { t } from '../lib/i18n';
/**
 * Choosing a photo file, once, for every place that accepts one.
 *
 * Two things matter for a listener on a phone and are easy to get wrong:
 *
 * * **Size and type are checked before anything is uploaded**, so a 40 MB raw file or a
 *   PDF is refused with a sentence instead of a 30-second spinner. The server checks
 *   again (it must: the browser can be lying), this is only the friendly first gate.
 * * **The object URL is released** whether the photo is framed, cancelled or refused.
 *
 * Nothing here touches the network or storage.
 */

export const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
export const MIN_PHOTO_SIDE = 96;
export const ACCEPTED_PHOTO_TYPES = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif';

/** One sentence a listener can act on, or null when the file is fine. */
export function photoProblem(file: File): string | null {
  if (!file) return t("Choose a photo to upload.");
  const type = (file.type || '').toLowerCase();
  const named = /\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.name || '');
  if (type && !type.startsWith('image/') && !named) {
    return t("That file is not a photo. Choose a JPEG, PNG or WebP image.");
  }
  if (file.size > MAX_PHOTO_BYTES) {
    return t("That photo is too large. Choose one under {v0} MB.", { v0: Math.round(MAX_PHOTO_BYTES / (1024 * 1024)) });
  }
  if (file.size < 512) return t("That file looks empty. Choose another photo.");
  return null;
}

/** A readable name for the picked file, short enough for one line. */
export function fileName(file: File): string {
  const name = (file.name || 'photo').trim();
  return name.length > 42 ? `${name.slice(0, 30)}…${name.slice(-8)}` : name;
}
