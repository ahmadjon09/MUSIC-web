import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AppShell } from "@/components/shell/AppShell";
import { JsonLd } from "@/components/seo/JsonLd";
import { siteJsonLdGraph } from "@/lib/seo";

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://kyum.uz").replace(/\/$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "Kyum — musiqa",
    template: "%s · Kyum",
  },
  description:
    "Kyum — o'zbek va jahon musiqasi: qidiruv, pleylistlar, avtomatik mikslar va to'liq ekranli pleyer.",
  keywords: ["Kyum", "o'zbek musiqasi", "bepul musiqa", "onlayn musiqa tinglash", "music streaming"],
  applicationName: "Kyum",
  openGraph: {
    type: "website",
    siteName: "Kyum",
    locale: "uz_UZ",
    url: siteUrl,
    title: "Kyum — musiqa",
    description:
      "Kyum — o'zbek va jahon musiqasi: qidiruv, pleylistlar, avtomatik mikslar va to'liq ekranli pleyer.",
    images: [{ url: "/og/default.png", width: 1200, height: 630, alt: "Kyum — musiqa" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Kyum — musiqa",
    description: "O'zbek va jahon musiqasi: qidiruv, pleylistlar va to'liq ekranli pleyer.",
    images: ["/og/default.png"],
  },
  robots: { index: true, follow: true, "max-image-preview": "large" },
  alternates: {
    canonical: "/",
    types: { "application/rss+xml": [{ title: "Kyum — Reytinglar", url: "/rss.xml" }] },
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0b0d13" },
    { media: "(prefers-color-scheme: light)", color: "#f6f7fb" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/** Runs before first paint: the stored theme wins, no flash of the wrong side. */
const themeInit = `(function(){try{var t=localStorage.getItem("kyum.theme.v1");var d=t?t==="dark":true;document.documentElement.classList.toggle("dark",d);}catch(e){document.documentElement.classList.add("dark");}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="uz" className="dark h-full antialiased" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
        <JsonLd id="site-metadata" data={siteJsonLdGraph()} />
      </head>
      <body className="min-h-full">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
