export const dynamic = "force-static";

import type { MetadataRoute } from "next";
import { API_BASE, SITE_URL } from "@/lib/env";

/**
 * The sitemap regenerates on every build — and the build runs on a schedule —
 * so a track that appears in the catalogue reaches the sitemap within a day
 * without anyone touching this file. Track and artist paths come from the
 * API's own index (`/api/v1/seo/sitemap`), which is the same list the API's
 * XML sitemap serves.
 */
const STATIC_PATHS: Array<{ path: string; changeFrequency: "hourly" | "daily" | "weekly" | "monthly"; priority: number }> = [
  { path: "/", changeFrequency: "daily", priority: 1.0 },
  { path: "/charts", changeFrequency: "hourly", priority: 0.9 },
  { path: "/genres", changeFrequency: "weekly", priority: 0.8 },
  { path: "/search", changeFrequency: "daily", priority: 0.8 },
  { path: "/library", changeFrequency: "weekly", priority: 0.5 },
  { path: "/request", changeFrequency: "weekly", priority: 0.5 },
  { path: "/terms", changeFrequency: "monthly", priority: 0.3 },
  { path: "/privacy", changeFrequency: "monthly", priority: 0.3 },
];

interface ApiSitemap {
  items?: Array<{ path: string; updated_at?: number }>;
  artists?: Array<{ path: string; updated_at?: number }>;
  genres?: Array<{ path: string }>;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = STATIC_PATHS.map((entry) => ({
    url: `${SITE_URL}${entry.path}`,
    lastModified: now,
    changeFrequency: entry.changeFrequency,
    priority: entry.priority,
  }));

  let api: ApiSitemap | null = null;
  if (API_BASE) {
    try {
      const response = await fetch(`${API_BASE}/api/v1/seo/sitemap`, {
        signal: AbortSignal.timeout(8000),
        headers: { Accept: "application/json" },
      });
      if (response.ok) api = (await response.json()) as ApiSitemap;
    } catch {
      /* offline build: ship the static paths only */
    }
  }

  const seen = new Set(entries.map((entry) => entry.url));
  const push = (path: string, updated?: number, priority = 0.7) => {
    const url = `${SITE_URL}${path}`;
    if (seen.has(url)) return;
    seen.add(url);
    entries.push({
      url,
      lastModified: updated ? new Date(updated * 1000) : now,
      changeFrequency: "weekly",
      priority,
    });
  };

  for (const genre of api?.genres ?? []) push(genre.path, undefined, 0.8);
  for (const artist of api?.artists ?? []) push(artist.path, artist.updated_at, 0.6);
  for (const track of api?.items ?? []) push(track.path, track.updated_at, 0.7);

  return entries;
}
