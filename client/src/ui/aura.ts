import { useEffect, useState } from 'react';
import type { Artwork } from '../lib/types';

/**
 * The colour of a cover, as an `R G B` triplet that CSS can put inside
 * `rgb(var(--aura) / 0.35)`.
 *
 * It is read once from a 40×40 downscale of the artwork and cached by URL, so a shelf
 * of covers costs one tiny canvas draw each and no extra network request (the image is
 * the one already on screen). Any failure — a blocked canvas, a missing cover, an SVG
 * that refuses to decode — quietly falls back to the colour the id hashes to. Nothing
 * on the page depends on this colour being exact.
 */
const palette = new Map<string, string>();

function hslTriplet(hue: number, saturation: number, lightness: number): string {
  // Hex → hue is overkill for a fallback; HSL is converted by hand once per seed.
  const h = ((hue % 360) + 360) % 360;
  const s = saturation / 100;
  const l = lightness / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `${Math.round((r + m) * 255)} ${Math.round((g + m) * 255)} ${Math.round((b + m) * 255)}`;
}

/** A stable, pleasant colour for anything without a picture. */
export function auraFor(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = (hash >>> 0) % 360;
  return hslTriplet(hue, 58, 48);
}

function vibrant(source: HTMLCanvasElement): string | null {
  const context = source.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  let data: Uint8ClampedArray;
  try {
    data = context.getImageData(0, 0, source.width, source.height).data;
  } catch {
    return null; // Tainted: the host did not send CORS headers.
  }
  const buckets = new Map<number, { weight: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 16) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const alpha = data[i + 3]!;
    if (alpha < 180) continue;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const light = (max + min) / 510;
    if (light < 0.08 || light > 0.93 || chroma < 12) continue;
    // Mid-tones carry the identity of the cover; near-black sleeves and blown-out
    // whites would both give a dull, muddy glow.
    const weight = chroma * (1 - Math.abs(light - 0.52) * 1.4);
    if (weight <= 0) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.weight += weight;
      bucket.r += r * weight;
      bucket.g += g * weight;
      bucket.b += b * weight;
    } else {
      buckets.set(key, { weight, r: r * weight, g: g * weight, b: b * weight });
    }
  }
  let best: { weight: number; r: number; g: number; b: number } | null = null;
  for (const bucket of buckets.values()) if (!best || bucket.weight > best.weight) best = bucket;
  if (!best) return null;
  return `${Math.round(best.r / best.weight)} ${Math.round(best.g / best.weight)} ${Math.round(best.b / best.weight)}`;
}

/** Draw a cover into a tiny canvas off the main thread and return its dominant colour. */
function readColor(url: string, signal: { cancelled: boolean }, done: (color: string) => void): void {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.decoding = 'async';
  image.onload = () => {
    if (signal.cancelled) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 40;
      canvas.height = 40;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return;
      context.drawImage(image, 0, 0, 40, 40);
      const color = vibrant(canvas);
      if (!color) return;
      palette.set(url, color);
      done(color);
    } catch {
      /* The fallback is already on screen. */
    }
  };
  image.src = url;
}

export function useArtworkAura(art: Artwork | null | undefined, seed: string, eager = true): string {
  const url = art?.small ?? art?.medium ?? art?.large ?? '';
  const fallback = palette.get(url) ?? auraFor(seed);
  const [color, setColor] = useState(fallback);

  useEffect(() => {
    if (!url) {
      setColor(auraFor(seed));
      return;
    }
    const cached = palette.get(url);
    if (cached) {
      setColor(cached);
      return;
    }
    setColor(auraFor(seed));
    if (!eager) return;
    // Reading pixels needs CORS. In production the pictures come from the API's own
    // origin, and a plain <img> may be served without it; trying anyway would spend a
    // second request per cover only to fail. The hashed colour is already on screen.
    try {
      if (/^https?:/i.test(url) && new URL(url, location.href).origin !== location.origin) return;
    } catch {
      return;
    }
    const signal = { cancelled: false };
    readColor(url, signal, setColor);
    return () => {
      signal.cancelled = true;
    };
  }, [url, seed, eager]);

  return color;
}
