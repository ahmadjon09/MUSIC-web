export const dynamic = "force-static";

import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/env";

/** Crawl the app; the catalogue sitemap lives at /sitemap.xml. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/settings", "/queue"] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
