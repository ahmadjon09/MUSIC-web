import type { Metadata } from "next";
import { staticMeta } from "@/lib/seo";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Ro'yxatdan o'tish",
  description:
    "Kyumda bepul hisob oching — kutubxona, pleylist va talablar saqlanadi.",
  keywords: [
  "ro'yxatdan o'tish",
  "register",
  "bepul hisob",
  ],
  path: "/register",
  image: "/og/route-register.png",  noindex: true,
});

export default function Page() {
  return <Client />;
}
