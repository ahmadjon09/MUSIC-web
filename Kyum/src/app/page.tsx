import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  description:
    "Kyum — o'zbek va jahon musiqasi: qidiruv, pleylistlar, avtomatik mikslar va to'liq ekranli pleyer. Bepul onlayn tinglang.",
  keywords: [
  "bepul musiqa",
  "onlayn musiqa",
  "o'zbekcha qo'shiq",
  "kyum",
  ],
  path: "/",
  image: "/og/route-home.png",
});

export default function Page() {
  return <Client />;
}
