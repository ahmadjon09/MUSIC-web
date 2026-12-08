import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Profil",
  description:
    "Hisobingiz, e'tiboringiz va sozlamalaringiz.",
  keywords: [
  "profil",
  "profile",
  ],
  path: "/profile",
  image: "/og/route-profile.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
