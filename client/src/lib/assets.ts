/**
 * Image and avatar addresses.
 *
 * The API publishes every image as a path on itself (`/api/v1/art/...`,
 * `/api/v1/avatar/...`), so a page never learns where a cover really comes from.
 * In the default deployment the browser talks to this site and `/api/*` is
 * proxied, so those paths already resolve. When the browser talks to the API on
 * another origin (`PUBLIC_API_BASE`), the same path would hit this site instead
 * and 404, so the API origin has to go in front.
 *
 * A picture that lives on the image host already carries its own absolute
 * address, and is left exactly as it is: nothing rewrites it.
 *
 * `absolutizeAssets` does the rewriting once, where a response is parsed, instead
 * of every component remembering to. With no API origin configured it does
 * nothing at all.
 */

const CONFIGURED_BASE = __API_BASE__.replace(/\/$/, '');

/** Only paths the API itself serves images from are rewritten. */
const IMAGE_PREFIXES = ['/api/v1/art/', '/api/v1/avatar/'];

function isImagePath(value: string): boolean {
  return IMAGE_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/** One address, ready for an `<img src>`. `null` and absolute URLs pass through. */
export function assetUrl(url: string | null | undefined, base: string = CONFIGURED_BASE): string | null {
  if (!url) return null;
  if (!base || !isImagePath(url)) return url;
  return `${base}${url}`;
}

/**
 * Rewrite every image path inside freshly parsed JSON, in place.
 *
 * Walking the structure (rather than naming fields) means a new image field in
 * the API is covered without touching this file. The input must be data that was
 * just parsed from a response: it is mutated, which is what keeps this free for
 * the common case of a 24-item page.
 */
export function absolutizeAssets<T>(value: T, base: string = CONFIGURED_BASE): T {
  if (!base) return value;
  walk(value, base, 0);
  return value;
}

function walk(node: unknown, base: string, depth: number): void {
  if (depth > 8 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      const item = node[index];
      if (typeof item === 'string') {
        if (isImagePath(item)) node[index] = `${base}${item}`;
      } else {
        walk(item, base, depth + 1);
      }
    }
    return;
  }
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const item = record[key];
    if (typeof item === 'string') {
      if (isImagePath(item)) record[key] = `${base}${item}`;
    } else {
      walk(item, base, depth + 1);
    }
  }
}
