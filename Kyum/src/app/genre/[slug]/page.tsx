import type { Metadata } from "next";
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
  return {
    title: `${label} — treklar`,
    description: `${label} janri bo'yicha treklar, reytinglar va mikslar — Kyumda onlayn tinglang.`,
    openGraph: { title: `${label} · Kyum`, description: `${label} janridagi treklar` },
  };
}

export default function GenrePage({ params }: { params: Promise<{ slug: string }> }) {
  return <GenreClient params={params} />;
}
