"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Genre } from "@/lib/types";
import { PageSpinner } from "@/components/ui/Spinner";
import { A } from "@/components/A";

const FALLBACK = ["uzbek", "pop", "lofi", "house", "techno", "hiphop", "electronic", "ambient", "chill", "jazz", "rock", "rnb"];

export default function GenresPage() {
  const [genres, setGenres] = useState<Genre[] | null>(null);

  useEffect(() => {
    void api
      .genres()
      .then(setGenres)
      .catch(() => setGenres([]));
  }, []);

  if (!genres) return <PageSpinner />;
  const list = genres.length > 0 ? genres : FALLBACK.map((slug) => ({ id: slug, slug, name_uz: slug, name_ru: slug, name_en: slug }));

  return (
    <div className="page-enter mx-auto max-w-4xl px-4 pt-6 pb-10 sm:px-6">
      <h1 className="mb-1 text-2xl font-black tracking-tight">Janrlar</h1>
      <p className="mb-5 text-sm text-ink-3">Kayfiyatga qarab tanlang</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {list.map((genre, index) => (
          <A
            key={genre.slug}
            href={`/genre/${genre.slug}`}
            className="group relative overflow-hidden rounded-2xl p-4 shadow-card transition hover:scale-[1.02]"
            style={{
              background: `linear-gradient(135deg, hsl(${(index * 53) % 360} 65% 40%), hsl(${(index * 53 + 80) % 360} 70% 22%))`,
            }}
          >
            <span className="text-base font-black text-white drop-shadow">{genre.name_uz || genre.slug}</span>
          </A>
        ))}
      </div>
    </div>
  );
}
