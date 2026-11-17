/**
 * The photo being framed, waiting for the cropper.
 *
 * Every overlay in this app is a value in the URL, and a picked file cannot go in an
 * address. So the file waits here — in memory, never in storage — and the cropper, which
 * *is* the URL value (`?modal=crop.avatar`), picks it up by its purpose. That keeps the
 * rules intact: Back closes the cropper and nothing else, and a link to the cropper with
 * no file behind it shows "choose a photo" instead of a blank screen.
 *
 * The object URL is revoked the moment it is claimed or replaced, so a cancelled framing
 * never leaks a multi-megabyte blob for the life of the tab.
 */

export type CropPurpose = 'avatar' | 'playlist';

export interface CropJob {
  purpose: CropPurpose;
  /** What the file is called, for the line under the preview. */
  name: string;
  /** `blob:` address of the picked file. */
  url: string;
  /** The playlist a cover is for. */
  playlistId?: string;
  /** Called with the framed square once the listener confirms. */
  commit: (crop: { x: number; y: number; side: number }) => Promise<void> | void;
}

let job: CropJob | null = null;

/** Hand a picked file to the cropper. Replaces (and releases) whatever was waiting. */
export function startCrop(next: Omit<CropJob, 'url'> & { file: Blob }): void {
  release();
  const url = URL.createObjectURL(next.file);
  const { file, ...rest } = next;
  void file;
  job = { ...rest, url };
}

/** The waiting job for `purpose`, if it is still there. */
export function peekCrop(purpose?: CropPurpose): CropJob | null {
  if (!job) return null;
  if (purpose && job.purpose !== purpose) return null;
  return job;
}

/** Take the job (it is no longer waiting) and release its object URL. */
export function takeCrop(purpose: CropPurpose): CropJob | null {
  const found = peekCrop(purpose);
  if (!found) return null;
  job = null;
  // The caller now owns the URL and is what revokes it.
  return found;
}

/** Drop the waiting job and free its bytes. */
export function release(): void {
  if (!job) return;
  URL.revokeObjectURL(job.url);
  job = null;
}

/** Test hook: forget everything without touching URLs (jsdom has no createObjectURL). */
export function resetCropSession(): void {
  job = null;
}
