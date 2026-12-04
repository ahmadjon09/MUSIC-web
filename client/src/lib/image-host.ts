/**
 * Where the pictures live.
 *
 * The API uploads every cover and profile photo to imgbb.com and serves it
 * from that host's CDN, so the browser loads pictures from there and the API is
 * not woken for one. The API answers with a full address for a hosted picture,
 * and a path on itself for one that could not be uploaded.
 *
 * One list of allowed hosts, shared by the Content-Security-Policy and by the
 * check that decides whether an address may be rendered, so the two cannot
 * disagree: what the policy allows is exactly what the app renders.
 */
export const IMAGE_HOST_ORIGIN = 'https://i.ibb.co';

/** The hosts a picture may come from. */
export const IMAGE_HOST_ORIGINS: readonly string[] = [IMAGE_HOST_ORIGIN];

/**
 * The address of the page, when there is one.
 *
 * This module is read by the build scripts as well as by the app, and the
 * build has no page, so the address is asked for in a way that works in both.
 */
function pageAddress(): string {
  const here = (globalThis as { location?: { href?: string } }).location;
  return typeof here?.href === 'string' ? here.href : 'https://auralis.invalid';
}

/** Is this address one of the hosts a picture may come from? */
export function isImageHostUrl(value: string): boolean {
  try {
    return IMAGE_HOST_ORIGINS.includes(new URL(value, pageAddress()).origin);
  } catch {
    return false;
  }
}
