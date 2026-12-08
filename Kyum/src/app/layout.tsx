import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AppShell } from "@/components/shell/AppShell";

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://kyum.uz").replace(/\/$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "Kyum — musiqa",
    template: "%s · Kyum",
  },
  description:
    "Kyum — o'zbek va jahon musiqasi: qidiruv, pleylistlar, avtomatik mikslar va to'liq ekranli pleyer.",
  openGraph: {
    type: "website",
    siteName: "Kyum",
    locale: "uz_UZ",
    url: siteUrl,
  },
  robots: { index: true, follow: true },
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
      </head>
      <body className="min-h-full">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
