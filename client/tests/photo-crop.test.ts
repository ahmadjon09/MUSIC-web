// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  backgroundStyle,
  centreOf,
  clampCrop,
  cropFields,
  cropFromCentre,
  initialCrop,
  MAX_ZOOM,
  zoomOf,
} from '../src/features/crop';
import { peekCrop, release, resetCropSession, startCrop, takeCrop } from '../src/features/cropSession';
import { fileName, MAX_PHOTO_BYTES, photoProblem } from '../src/features/photoPicker';
import { makeToken, parseToken } from '../src/modals/codec';

const image = { width: 1200, height: 800 };

describe('crop geometry', () => {
  it('starts with the whole shorter edge, centred', () => {
    const crop = initialCrop(image);
    expect(crop.side).toBe(1);
    expect(crop.x).toBeCloseTo(1 / 6, 5); // (1200 - 800) / 2 / 1200
    expect(crop.y).toBeCloseTo(0, 5);
  });

  it('keeps the square inside the photo at every zoom and pan', () => {
    for (const zoom of [1, 1.3, 2, MAX_ZOOM]) {
      for (const panX of [-1, 0, 0.5, 1, 2]) {
        for (const panY of [-1, 0, 0.5, 1, 2]) {
          const crop = cropFromCentre(panX, panY, zoom, image);
          expect(crop.side).toBeCloseTo(1 / zoom, 6);
          expect(crop.x).toBeGreaterThanOrEqual(-1e-9);
          expect(crop.y).toBeGreaterThanOrEqual(-1e-9);
          // The square, expressed in fractions of each axis, must fit the image.
          const short = Math.min(image.width, image.height);
          expect(crop.x + (crop.side * short) / image.width).toBeLessThanOrEqual(1 + 1e-9);
          expect(crop.y + (crop.side * short) / image.height).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });

  it('round-trips a crop through its centre', () => {
    for (const zoom of [1, 1.75, 3]) {
      const crop = cropFromCentre(0.42, 0.61, zoom, image);
      const centre = centreOf(crop, image);
      const again = cropFromCentre(centre.panX, centre.panY, zoom, image);
      expect(again.x).toBeCloseTo(crop.x, 6);
      expect(again.y).toBeCloseTo(crop.y, 6);
    }
  });

  it('never zooms out past the whole photo', () => {
    expect(zoomOf(cropFromCentre(0.5, 0.5, 0.2, image))).toBeCloseTo(1, 6);
    expect(zoomOf(cropFromCentre(0.5, 0.5, 99, image))).toBeCloseTo(MAX_ZOOM, 6);
  });

  it('clamps junk instead of producing NaN in an upload', () => {
    expect(clampCrop({ x: Number.NaN, y: -5, side: Number.NaN })).toEqual({ x: 0, y: 0, side: 1 });
    expect(cropFields({ x: 0.123456, y: 0.5, side: 0.9 }, image)).toEqual({
      x: '0.1235',
      y: '0.1000', // 0.5 would push a half-height square off the bottom of a 1200×800
      side: '0.9000',
    });
  });

  it('describes the preview so the framed part fills the circle', () => {
    const crop = cropFromCentre(0.5, 0.5, 2, image);
    const style = backgroundStyle(crop, image, 200);
    // 400 source pixels shown across 200 display pixels: the photo is drawn twice life size.
    const short = Math.min(image.width, image.height);
    const covered = 200 / (crop.side * short);
    expect(style.backgroundSize).toBe(`${image.width * covered}px ${image.height * covered}px`);
    expect(style.backgroundPosition).not.toContain('NaN');
  });
});

describe('the waiting file', () => {
  beforeEach(() => {
    resetCropSession();
    // jsdom has no object URLs; a counter is enough to prove release/claim discipline.
    let n = 0;
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => `blob:${++n}`;
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => undefined;
  });

  const file = () => new File([new Uint8Array(1024)], 'me.jpg', { type: 'image/jpeg' });

  it('holds the picked file until the cropper claims it', () => {
    startCrop({ purpose: 'avatar', name: 'me.jpg', file: file(), commit: () => undefined });
    expect(peekCrop('avatar')?.name).toBe('me.jpg');
    expect(peekCrop('playlist')).toBeNull();
    const taken = takeCrop('avatar');
    expect(taken?.url).toMatch(/^blob:\d+$/);
    expect(taken?.name).toBe('me.jpg');
    expect(peekCrop()).toBeNull();
  });

  it('replaces the previous file rather than piling up blobs', () => {
    startCrop({ purpose: 'avatar', name: 'one.jpg', file: file(), commit: () => undefined });
    startCrop({ purpose: 'avatar', name: 'two.jpg', file: file(), commit: () => undefined });
    expect(peekCrop('avatar')?.name).toBe('two.jpg');
  });

  it('releases on cancel', () => {
    startCrop({ purpose: 'playlist', name: 'cover.png', file: file(), commit: () => undefined });
    release();
    expect(peekCrop()).toBeNull();
  });
});

describe('choosing a file', () => {
  const made = (name: string, type: string, size: number) => {
    const file = new File(['x'], name, { type });
    Object.defineProperty(file, 'size', { value: size });
    return file;
  };

  it('accepts the formats the server decodes', () => {
    for (const [name, type] of [
      ['a.jpg', 'image/jpeg'],
      ['b.png', 'image/png'],
      ['c.webp', 'image/webp'],
      ['d.heic', ''],
    ]) {
      expect(photoProblem(made(name!, type!, 5000))).toBeNull();
    }
  });

  it('refuses the wrong kind of file with a sentence', () => {
    expect(photoProblem(made('notes.pdf', 'application/pdf', 5000))).toContain('not a photo');
    expect(photoProblem(made('huge.jpg', 'image/jpeg', MAX_PHOTO_BYTES + 1))).toContain('too large');
    expect(photoProblem(made('empty.jpg', 'image/jpeg', 10))).toContain('empty');
  });

  it('shortens a very long filename for one line of text', () => {
    const long = `${'a'.repeat(60)}.jpeg`;
    expect(fileName(made(long, 'image/jpeg', 5000)).length).toBeLessThanOrEqual(42);
  });
});

describe('the cropper is a URL value', () => {
  it('parses both purposes and rejects anything else', () => {
    expect(parseToken('crop.avatar')?.kind).toBe('crop');
    expect(parseToken('crop.playlist')?.args).toEqual(['playlist']);
    expect(parseToken('crop')).toBeNull();
    expect(parseToken('crop.track')).toBeNull();
  });

  it('makes the token the codec reads back', () => {
    expect(makeToken('crop', 'avatar')).toBe('crop.avatar');
    expect(parseToken(makeToken('crop', 'playlist'))?.args).toEqual(['playlist']);
  });
});
