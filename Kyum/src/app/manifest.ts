import type { MetadataRoute } from "next";

export const dynamic = "force-static";

/** Installable-home metadata; icons are baked by scripts/generate-og.mjs. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kyum — musiqa",
    short_name: "Kyum",
    description:
      "O'zbek va jahon musiqasi: qidiruv, pleylistlar, avtomatik mikslar va to'liq ekranli pleyer.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#0b0d13",
    theme_color: "#0b0d13",
    lang: "uz",
    categories: ["music", "entertainment"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
