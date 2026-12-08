import type { Metadata } from "next";
import { absoluteUrl, staticMeta } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import Client from "./client";

export const metadata: Metadata = staticMeta({
  title: "Janrlar",
  description:
    "O'zbek, pop, lo-fi, hip-hop, jazz, rock va boshqa janrlar — kayfiyatga qarab tanlang va Kyumda onlayn tinglang.",
  keywords: [
  "janrlar",
  "music genres",
  "o'zbek pop",
  "lo-fi",
  "hip-hop",
  ],
  path: "/genres",
  image: "/og/route-genres.png",
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={{
          "@type": "CollectionPage",
          "@id": `${absoluteUrl("/genres")}#page`,
          name: "Janrlar · Kyum",
          url: absoluteUrl("/genres"),
          isPartOf: { "@id": `${absoluteUrl("/")}/#website` },
        }}
      />
      <Client />
    </>
  );
}
