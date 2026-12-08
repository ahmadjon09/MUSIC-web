import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Kutubxonam",
  description:
    "Sevimli treklaringiz, tinglash tarixingiz va pleylistlaringiz bir joyda.",
  keywords: [
  "kutubxona",
  "sevimli treklar",
  "listening history",
  ],
  path: "/library",
  image: "/og/route-library.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
