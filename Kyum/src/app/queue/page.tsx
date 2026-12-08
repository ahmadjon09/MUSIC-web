import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Navbat",
  description:
    "Keyingi treklar navbati: qo'shing, almashtiring, davom ettiring.",
  keywords: [
  "navbat",
  "queue",
  "pleylist navbati",
  ],
  path: "/queue",
  image: "/og/route-queue.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
