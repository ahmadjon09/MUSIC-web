/**
 * The maths behind the profile photo cropper, kept apart from the component so it can
 * be tested without a browser.
 *
 * A listener drags and zooms a photo behind a square hole; what the server needs to
 * know is which square of the original that is. Everything here speaks the same
 * language as `POST /api/v1/me/photo`: `x`/`y` are the top-left corner of the square as
 * a fraction of the image, and `side` is its length as a fraction of the image's
 * *shorter* edge (so the square always fits inside the photo).
 */

/** What the crop box covers: `x`, `y` in 0..1 of the image, `side` in 0..1 of its shorter edge. */
export interface Crop {
  x: number;
  y: number;
  side: number;
}

export interface Size {
  width: number;
  height: number;
}

export const WHOLE: Crop = { x: 0, y: 0, side: 1 };
/** Zoom cannot go below the largest square that fits: there is nothing outside the photo. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/**
 * Pull a crop inside the photo.
 *
 * `x`/`y` are fractions of width and height while `side` is a fraction of the shorter
 * edge, so the limit is per axis: on a 1200×800 photo a full-height square may start at
 * `x = 1/6`, not at 0. Passing the image gets that exactly right; without it the bounds
 * assume a square photo.
 */
export function clampCrop(crop: Crop, image?: Size): Crop {
  const side = clamp(Number.isFinite(crop.side) ? crop.side : 1, 0.05, 1);
  const short = image ? Math.min(image.width, image.height) : 1;
  const width = image ? Math.max(1, image.width) : 1;
  const height = image ? Math.max(1, image.height) : 1;
  const maxX = Math.max(0, 1 - (side * short) / width);
  const maxY = Math.max(0, 1 - (side * short) / height);
  return {
    side,
    x: clamp(Number.isFinite(crop.x) ? crop.x : 0, 0, maxX),
    y: clamp(Number.isFinite(crop.y) ? crop.y : 0, 0, maxY),
  };
}

/** 1 means "the whole shorter edge"; anything above that is zoomed in. */
export function zoomOf(crop: Crop): number {
  return 1 / crop.side;
}

/**
 * The crop for a square of pixels the listener has panned: `panX`/`panY` are where the
 * centre of the square sits in the image, in 0..1 of width and height.
 */
export function cropFromCentre(panX: number, panY: number, zoom: number, image: Size): Crop {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const side = 1 / z;
  const short = Math.min(image.width, image.height);
  // Converting the centre into a top-left in *fraction of width/height* means the same
  // point of the photo stays under the same point of the frame at every zoom level.
  const halfX = (side * short) / 2 / Math.max(1, image.width);
  const halfY = (side * short) / 2 / Math.max(1, image.height);
  return clampCrop(
    {
      x: clamp(panX, halfX, 1 - halfX) - halfX,
      y: clamp(panY, halfY, 1 - halfY) - halfY,
      side,
    },
    image,
  );
}

/** Where the centre of the square currently sits (the inverse of `cropFromCentre`). */
export function centreOf(crop: Crop, image: Size): { panX: number; panY: number } {
  const short = Math.min(image.width, image.height);
  return {
    panX: crop.x + (crop.side * short) / 2 / Math.max(1, image.width),
    panY: crop.y + (crop.side * short) / 2 / Math.max(1, image.height),
  };
}

/** The whole square that fits in the photo, centred: where a freshly picked file starts. */
export function initialCrop(image: Size): Crop {
  const short = Math.min(image.width, image.height);
  return clampCrop(
    {
      x: (1 - short / image.width) / 2,
      y: (1 - short / image.height) / 2,
      side: 1,
    },
    image,
  );
}

/**
 * CSS for the preview: the photo as a background of a square element, off by
 * `background-size`/`background-position` so the framed part fills it.
 */
export function backgroundStyle(crop: Crop, image: Size, box: number): {
  backgroundSize: string;
  backgroundPosition: string;
} {
  const short = Math.min(image.width, image.height);
  const covered = box / (crop.side * short); // display pixels per source pixel
  return {
    backgroundSize: `${image.width * covered}px ${image.height * covered}px`,
    backgroundPosition: `${-crop.x * image.width * covered}px ${-crop.y * image.height * covered}px`,
  };
}

/** Form fields for the upload request. */
export function cropFields(crop: Crop, image?: Size): Record<string, string> {
  const clean = clampCrop(crop, image);
  return { x: clean.x.toFixed(4), y: clean.y.toFixed(4), side: clean.side.toFixed(4) };
}

/** Best-effort pixel size for a file, without keeping the object URL around. */
export function imageSize(src: string): Promise<Size> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('image_unreadable'));
    img.src = src;
  });
}

/**
 * Cut the framed square out of a file in the browser, as a small square JPEG data URL.
 *
 * A playlist cover is kept on this device (playlists are local, see docs/DECISIONS.md),
 * so it has to survive a reload inside `localStorage`. A 256px JPEG at 0.82 is around
 * 15 kB, which fits next to a whole library; the original file is not kept.
 */
export async function framedSquare(file: Blob, crop: Crop, side = 256): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const bitmap = await loadBitmap(url);
    const width = 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width;
    const height = 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height;
    const clean = clampCrop(crop, { width, height });
    const short = Math.min(width, height);
    const box = Math.max(1, Math.round(short * clean.side));
    const left = Math.min(Math.max(0, Math.round(width * clean.x)), Math.max(0, width - box));
    const top = Math.min(Math.max(0, Math.round(height * clean.y)), Math.max(0, height - box));
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas_unavailable');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap as CanvasImageSource, left, top, box, box, 0, 0, side, side);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadBitmap(url: string): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(await (await fetch(url)).blob());
    } catch {
      /* fall through to an <img>; some engines refuse certain formats this way */
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image_unreadable'));
    img.src = url;
  });
}
