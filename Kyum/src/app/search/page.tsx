import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Qidiruv",
  description:
    "Trek, ijodkor va pleylistlarni qidiring — Kyumda musiqa bir necha soniyada topiladi.",
  keywords: [
  "qidiruv",
  "musiqa qidiruv",
  "search songs",
  "trek topish",
  ],
  path: "/search",
  image: "/og/route-search.png",
});

export default function Page() {
  return <Client />;
}
