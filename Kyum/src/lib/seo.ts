import type { Metadata } from "next";
import { API_BASE, SITE_URL } from "@/lib/env";

/** The album page seeds itself from one track, so it only ever knows this much. */
export interface AlbumSeo {
  id: string;
  name: string;
  artist: string;
}

/**
 * Page metadata in one place — zero Cloudflare Workers.
 *
 * Two halves:
 *
 * - **Static routes** (`, charts, genres, …`) export `staticMeta(…)` from their
 *   `page.tsx`, so the prerendered HTML carries real `<title>`, canonical,
 *   OpenGraph / Twitter cards and keywords — no JavaScript needed to read them.
 * - **Entity routes** (`/track/…`, `/artist/…`, …) live behind the static-export
 *   shell, so their views call `useTrackMetadata(…)` and friends: the same tags
 *   plus Schema.org JSON-LD are written into `<head>` the moment the data
 *   arrives. Google executes JavaScript; the tags are idempotent and diffed.
 *
 * OpenGraph images: fixed routes use the PNGs `scripts/generate-og.mjs` bakes
 * into `/public/og/` at build time; entities use the API's `…/api/v1/og.png`
 * card (real cover art, rendered server-side by FastAPI — also workerless).
 */

export const BRAND = "Kyum";

export const DEFAULT_DESCRIPTION =
  "Kyum — o'zbek va jahon musiqasi: bepul onlayn tinglang, qidirib toping, pleylist yarating va har qanday qurilmada davom ettiring.";

/** Site-wide base keywords; every page adds its own on top. */
export const DEFAULT_KEYWORDS = [
  "Kyum",
  "o'zbek musiqasi",
  "bepul musiqa",
  "onlayn musiqa tinglash",
  "o'zbekcha qo'shiqlar",
  "musiqa pleyer",
  "treklar",
  "ijodkorlar",
  "pleylist",
  "reytinglar",
  "music streaming",
  "uzbek songs online",
];

/** Absolute address for a path on this site. */
export function absoluteUrl(path: string): string {
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

export type OgKind = "track" | "artist" | "playlist" | "album" | "genre" | "site";

/**
 * OpenGraph card address (1200×630).
 *
 * - `site` → the build-time default card (`/public/og/default.png`).
 * - everything else with an id → the API's auto-generated card with the real
 *   cover art (`/api/v1/og.png`), which is plain FastAPI — no edge worker.
 */
export function ogImageUrl(kind: OgKind, id?: string): string {
  if (kind === "site" || !id) return absoluteUrl("/og/default.png");
  if (!API_BASE) return absoluteUrl("/og/default.png");
  const params = new URLSearchParams({ kind: kind === "album" ? "playlist" : kind, id });
  params.set("v", "1");
  return `${API_BASE}/api/v1/og.png?${params.toString()}`;
}

/** `3:42`-style input → schema.org `PT3M42S`. */
export function isoDuration(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [
    hours ? `${hours}H` : "",
    minutes ? `${minutes}M` : "",
    !hours && !minutes ? `${seconds}S` : seconds ? `${seconds}S` : "",
  ].filter(Boolean);
  return `PT${parts.join("")}`;
}

export function unique(values: Array<string | null | undefined | false>): string[] {
  return [...new Set(values.map((value) => (typeof value === "string" ? value.trim() : "")).filter(Boolean))];
}

export interface StaticMetaInput {
  /** Title without the brand; the template appends `· Kyum`. */
  title?: string;
  description: string;
  keywords?: string[];
  /** Canonical path, e.g. `/charts`. */
  path: string;
  /** Static OG card under `/public/og/`, default `/og/default.png`. */
  image?: string;
  imageAlt?: string;
  type?: string;
  noindex?: boolean;
}

/**
 * The `Metadata` object every static route exports — one source of truth for
 * title, description, keywords, canonical, OpenGraph and Twitter tags.
 */
export function staticMeta(input: StaticMetaInput): Metadata {
  const image = input.image ?? "/og/default.png";
  const keywords = unique([...DEFAULT_KEYWORDS, ...(input.keywords ?? [])]);
  return {
    title: input.title,
    description: input.description,
    keywords,
    alternates: {
      canonical: input.path,
      types: { "application/rss+xml": [{ title: "Kyum — Reytinglar", url: "/rss.xml" }] },
    },
    robots: input.noindex
      ? { index: false, follow: true }
      : { index: true, follow: true, "max-image-preview": "large" },
    openGraph: {
      type: (input.type ?? "website") as "website",
      siteName: BRAND,
      locale: "uz_UZ",
      url: absoluteUrl(input.path),
      title: input.title ? `${input.title} · ${BRAND}` : `${BRAND} — musiqa`,
      description: input.description,
      images: [{ url: absoluteUrl(image), width: 1200, height: 630, alt: input.imageAlt ?? `${input.title ?? BRAND} — ${BRAND}` }],
    },
    twitter: {
      card: "summary_large_image" as const,
      title: input.title ? `${input.title} · ${BRAND}` : `${BRAND} — musiqa`,
      description: input.description,
      images: [absoluteUrl(image)],
    },
  };
}

// ---------------------------------------------------------------------------

/** Site-wide Organization + WebSite + SearchAction + WebApplication graph. */
export function siteJsonLdGraph(origin: string = SITE_URL): Record<string, unknown>[] {
  return [
    {
      "@type": "WebSite",
      "@id": `${origin}/#website`,
      name: BRAND,
      url: origin,
      description: DEFAULT_DESCRIPTION,
      inLanguage: ["uz", "ru", "en"],
      potentialAction: {
        "@type": "SearchAction",
        target: `${origin}/search?q={search_term_string}`,
        "query-input": "required name=search_term_string",
      },
    },
    {
      "@type": "Organization",
      "@id": `${origin}/#organization`,
      name: BRAND,
      url: origin,
      logo: `${origin}/icons/icon-512.png`,
    },
    {
      "@type": "WebApplication",
      "@id": `${origin}/#app`,
      name: BRAND,
      url: origin,
      applicationCategory: "MultimediaApplication",
      operatingSystem: "All",
      inLanguage: ["uz", "ru", "en"],
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    },
  ];
}

export function breadcrumb(items: Array<{ name: string; url: string }>): Record<string, unknown> {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}


