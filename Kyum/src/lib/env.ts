/**
 * Where the browser calls the API. Empty means "same origin" — only useful
 * behind a proxy; on a static host the deploy sets NEXT_PUBLIC_API_URL.
 */
export const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");

/** Canonical site origin for metadata and the sitemap. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://kyum.uz").replace(/\/$/, "");
