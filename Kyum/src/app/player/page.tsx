import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "To'liq ekranli pleyer",
  description:
    "Kyum to'liq ekranli musiqa pleyeri: nazorat, tezlik va navbat bitta ekranda.",
  keywords: [
  "pleyer",
  "music player",
  "to'liq ekran",
  ],
  path: "/player",
  image: "/og/route-player.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
