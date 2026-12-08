import type { Metadata } from "next";
import { staticMeta, absoluteUrl } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Reytinglar",
  description:
    "Hozir trendy: eng ko'p eshitilayotgan treklar, jonli reyting va har soat yangilanuvchi top qo'shiqlar.",
  keywords: [
  "reytinglar",
  "trend qo'shiqlar",
  "top songs",
  "music charts",
  "hitlar",
  ],
  path: "/charts",
  image: "/og/route-charts.png",
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={{
          "@type": "CollectionPage",
          "@id": `${absoluteUrl("/charts")}#page`,
          name: "Reytinglar · Kyum",
          url: absoluteUrl("/charts"),
          isPartOf: { "@id": `${absoluteUrl("/")}/#website` },
        }}
      />
      <Client />
    </>
  );
}
