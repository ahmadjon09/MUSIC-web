import type { Metadata } from "next";
import { absoluteUrl, staticMeta } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import { GenreClient } from "./client";

const GENRES: Record<string, string> = {
  uzbek: "O'zbek musiqasi",
  pop: "Pop",
  lofi: "Lo-Fi",
  house: "House",
  techno: "Techno",
  hiphop: "Hip-Hop",
  electronic: "Elektron",
  ambient: "Ambient",
  chill: "Chill",
  jazz: "Jazz",
  rock: "Rock",
  rnb: "R&B",
  "drum-and-bass": "Drum & Bass",
};

/** The genre list is a server constant: prerender every one of them. */
export function generateStaticParams() {
  return Object.keys(GENRES).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const label = GENRES[slug] ?? slug.replace(/-/g, " ");
  return staticMeta({
    title: `${label} — treklar`,
    description: `${label} janri bo'yicha treklar, reytinglar va mikslar — Kyumda onlayn tinglang.`,
    keywords: [label, `${label} musiqa`, `${label} treklari`, `${label} pleylist`],
    path: `/genre/${slug}`,
    image: `/og/genre-${slug}.png`,
    imageAlt: `${label} — Kyum`,
  });
}

export default async function GenrePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const label = GENRES[slug] ?? slug.replace(/-/g, " ");
  return (
    <>
      <JsonLd
        data={{
          "@type": "CollectionPage",
          "@id": `${absoluteUrl(`/genre/${slug}`)}#page`,
          name: `${label} · Kyum`,
          url: absoluteUrl(`/genre/${slug}`),
          isPartOf: { "@id": `${absoluteUrl("/")}/#website` },
        }}
      />
      <GenreClient params={params} />
    </>
  );
}
