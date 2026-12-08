export const dynamic = "force-static";

import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/env";

/**
 * Crawl the app; the catalogue sitemap lives at /sitemap.xml.
 *
 * AI crawlers get an explicit allow (the 2026 default for public content):
 * GPTBot, PerplexityBot, ClaudeBot, Google-Extended, Applebot-Extended,
 * Amazonbot and cohere-ai. Auth-only and session-only shells stay hidden —
 * they carry no content a crawler could index.
 */
export default function robots(): MetadataRoute.Robots {
  const aiBots = [
    "GPTBot",
    "OAI-SearchBot",
    "ChatGPT-User",
    "PerplexityBot",
    "ClaudeBot",
    "Google-Extended",
    "Applebot-Extended",
    "Amazonbot",
    "cohere-ai",
  ];
  const hidden = ["/settings", "/queue", "/player", "/profile", "/library", "/login", "/register"];
  return {
    rules: [
      ...aiBots.map((userAgent) => ({ userAgent, allow: "/" as const })),
      { userAgent: "*", allow: "/", disallow: hidden },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
