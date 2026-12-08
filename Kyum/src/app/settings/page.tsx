import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Sozlamalar",
  description:
    "Kyum sozlamalari: mavzu, sifat va hisob boshqaruvi.",
  keywords: [
  "sozlamalar",
  "settings",
  ],
  path: "/settings",
  image: "/og/route-settings.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
