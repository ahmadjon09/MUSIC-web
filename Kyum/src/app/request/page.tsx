import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Talab qilish",
  description:
    "Yoqqan qo'shiqni talab qiling va u Kyum katalogida paydo bo'lishini kuting.",
  keywords: [
  "talab qilish",
  "song request",
  "musiqa so'rov",
  ],
  path: "/request",
  image: "/og/route-request.png",
});

export default function Page() {
  return <Client />;
}
