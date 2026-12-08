import { describe, expect, it } from "vitest";
import { DEFAULT_KEYWORDS, absoluteUrl, isoDuration, ogImageUrl, siteJsonLdGraph, staticMeta, unique } from "./seo";

describe("isoDuration", () => {
  it("formats schema.org durations", () => {
    expect(isoDuration(42_000)).toBe("PT42S");
    expect(isoDuration(222_000)).toBe("PT3M42S");
    expect(isoDuration(3_725_000)).toBe("PT1H2M5S");
    expect(isoDuration(3_600_000)).toBe("PT1H");
    expect(isoDuration(60_000)).toBe("PT1M");
  });

  it("refuses nonsense", () => {
    expect(isoDuration(0)).toBeUndefined();
    expect(isoDuration(-5)).toBeUndefined();
    expect(isoDuration(Number.NaN)).toBeUndefined();
  });
});

describe("unique keywords", () => {
  it("trims, drops empties and dedupes", () => {
    expect(unique([" pop ", "pop", "", null, undefined, false, "jazz"])).toEqual(["pop", "jazz"]);
  });
});

describe("ogImageUrl", () => {
  it("points the site card at the build-time PNG", () => {
    expect(ogImageUrl("site")).toBe("https://kyum.uz/og/default.png");
    expect(ogImageUrl("track")).toBe("https://kyum.uz/og/default.png"); // no id, no API
  });
});

describe("absoluteUrl", () => {
  it("joins paths onto the canonical origin", () => {
    expect(absoluteUrl("/charts")).toBe("https://kyum.uz/charts");
    expect(absoluteUrl("charts")).toBe("https://kyum.uz/charts");
  });
});

describe("staticMeta", () => {
  const meta = staticMeta({
    title: "Reytinglar",
    description: "Hozir trendy: eng ko'p eshitilayotgan treklar.",
    keywords: ["reytinglar", "top songs"],
    path: "/charts",
    image: "/og/route-charts.png",
  });

  it("keeps the canonical, keywords and the full card set", () => {
    expect(meta.alternates?.canonical).toBe("/charts");
    expect(meta.keywords).toContain("reytinglar");
    expect(meta.keywords).toContain(DEFAULT_KEYWORDS[0]);
    const images = (Array.isArray(meta.openGraph?.images) ? meta.openGraph.images : [meta.openGraph?.images]) as Array<{
      url?: string;
      width?: number;
    }>;
    expect(images[0]?.url).toBe("https://kyum.uz/og/route-charts.png");
    expect(images[0]?.width).toBe(1200);
    expect((meta.twitter as { card?: string } | undefined)?.card).toBe("summary_large_image");
    expect(meta.robots).toEqual({ index: true, follow: true, "max-image-preview": "large" });
  });

  it("hides app-only screens from the index", () => {
    const hidden = staticMeta({ description: "x", path: "/settings", noindex: true });
    expect((hidden.robots as { index?: boolean } | undefined)?.index).toBe(false);
  });
});

describe("siteJsonLdGraph", () => {
  const graph = siteJsonLdGraph("https://kyum.uz");
  const types = graph.map((node) => node["@type"]);

  it("ships the site, the org and the app with a search action", () => {
    expect(types).toEqual(["WebSite", "Organization", "WebApplication"]);
    const website = graph[0] as { potentialAction: { target: string } };
    expect(website.potentialAction.target).toContain("/search?q=");
  });
});
