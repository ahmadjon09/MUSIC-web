export const dynamic = "force-static";

import { API_BASE, SITE_URL } from "@/lib/env";

/**
 * RSS2.0 feed of what is trending — free, standard, and picked up by
 * aggregators within a day of the daily rebuild. Built at export time; when
 * the API is unreachable the feed still ships with the fixed pages.
 */
export async function GET(): Promise<Response> {
  const esc = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  let items = "";
  try {
    const response = await fetch(`${API_BASE}/api/v1/charts?limit=20`, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: "application/json" },
    });
    if (response.ok) {
      const data = (await response.json()) as {
        items?: Array<{ id: string; title: string; artist: string; duration_ms?: number }>;
      };
      items = (data.items ?? [])
        .map((track) => {
          const url = `${SITE_URL}/track/${encodeURIComponent(track.id)}`;
          return `    <item>
      <title>${esc(`${track.title} — ${track.artist}`)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <description>${esc(`Kyum reytingida: ${track.title} — ${track.artist}`)}</description>
    </item>`;
        })
        .join("\n");
    }
  } catch {
    /* offline build: ship the channel without items */
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Kyum — Reytinglar</title>
    <link>${SITE_URL}/</link>
    <description>O'zbek va jahon musiqasi: hozir trendy treklar, yangi pleylistlar va mikslar.</description>
    <language>uz</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=1800" },
  });
}
