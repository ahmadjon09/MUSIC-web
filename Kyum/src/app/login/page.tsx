import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Kirish",
  description:
    "Kyum hisobingizga kiring: kutubxonangiz va pleylistlaringiz sinxron bo'ladi.",
  keywords: [
  "kirish",
  "login",
  ],
  path: "/login",
  image: "/og/route-login.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
