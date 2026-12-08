"use client";

/**
 * Client half of the SEO module — see `@/lib/seo` for the server-safe half.
 * Entity routes (`/track/…`, `/artist/…`) live behind the static-export shell,
 * so their views call these hooks to write titles, cards and JSON-LD into the
 * real `<head>` the moment their data arrives.
 */
import { useEffect, useMemo } from "react";
import {
  absoluteUrl,
  breadcrumb,
  BRAND,
  DEFAULT_DESCRIPTION,
  DEFAULT_KEYWORDS,
  isoDuration,
  ogImageUrl,
  siteJsonLdGraph,
  unique,
} from "@/lib/seo";
import { SITE_URL } from "@/lib/env";
import type { AlbumSeo } from "@/lib/seo";
import type { Artist, Genre, Playlist, Track } from "@/lib/types";

// ---------------------------------------------------------------------------
// Client-side head writing (entity routes behind the static shell)
// ---------------------------------------------------------------------------

export interface PageMetadata {
  title: string;
  description?: string;
  keywords?: string[];
  /** Absolute image address. Defaults to the site card. */
  image?: string;
  /** `website`, `music.song`, `music.playlist`, `profile`, `album`. */
  type?: string;
  path?: string;
  noindex?: boolean;
  jsonLd?: Record<string, unknown> | Record<string, unknown>[];
}

function meta(attr: "name" | "property", key: string, value: string): void {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attr, key);
    document.head.appendChild(element);
  }
  if (element.content !== value) element.content = value;
}

function setJsonLd(id: string, payload: Record<string, unknown> | Record<string, unknown>[] | undefined): void {
  const existing = document.head.querySelector<HTMLScriptElement>(`#${id}`);
  if (!payload) {
    existing?.remove();
    return;
  }
  let script = existing;
  if (!script) {
    script = document.createElement("script");
    script.id = id;
    script.type = "application/ld+json";
    document.head.appendChild(script);
  }
  const serialized = JSON.stringify({ "@context": "https://schema.org", "@graph": Array.isArray(payload) ? payload : [payload] }).replace(
    /</g,
    "\\u003c",
  );
  if (script.textContent !== serialized) script.textContent = serialized;
}

function setCanonical(href: string): void {
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "canonical";
    document.head.appendChild(link);
  }
  if (link.href !== href) link.href = href;
}

/** Apply (and keep updated) every tag a page needs. Idempotent and DOM-diffed. */
export function applyMetadata(input: PageMetadata): void {
  if (typeof document === "undefined") return;
  const title = input.title.includes(BRAND) ? input.title : `${input.title} · ${BRAND}`;
  const description = (input.description ?? DEFAULT_DESCRIPTION).slice(0, 300);
  const path = input.path ?? (typeof location === "undefined" ? "/" : location.pathname);
  const canonical = absoluteUrl(path);
  const image = input.image ?? ogImageUrl("site");
  const keywords = unique([...DEFAULT_KEYWORDS, ...(input.keywords ?? [])]).join(", ");
  const imageAlt = `${input.title} — ${BRAND}`;

  if (document.title !== title) document.title = title;
  meta("name", "description", description);
  meta("name", "keywords", keywords);
  meta(
    "name",
    "robots",
    input.noindex ? "noindex,follow" : "index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1",
  );
  meta("name", "application-name", BRAND);

  meta("property", "og:site_name", BRAND);
  meta("property", "og:title", title);
  meta("property", "og:description", description);
  meta("property", "og:type", input.type ?? "website");
  meta("property", "og:url", canonical);
  meta("property", "og:locale", "uz_UZ");
  meta("property", "og:image", image);
  meta("property", "og:image:secure_url", image);
  meta("property", "og:image:alt", imageAlt);
  meta("property", "og:image:width", "1200");
  meta("property", "og:image:height", "630");
  meta("property", "og:image:type", "image/png");

  meta("name", "twitter:card", "summary_large_image");
  meta("name", "twitter:title", title);
  meta("name", "twitter:description", description);
  meta("name", "twitter:image", image);
  meta("name", "twitter:image:alt", imageAlt);

  setCanonical(canonical);
  setJsonLd("page-metadata", input.jsonLd);
}

/** Apply metadata only when its content actually changes. */
export function usePageMetadata(input: PageMetadata | null): void {
  const signature = useMemo(() => {
    if (!input) return "";
    return JSON.stringify([
      input.title,
      input.description ?? "",
      input.path ?? "",
      input.image ?? "",
      input.type ?? "",
      Boolean(input.noindex),
      input.keywords ?? [],
      input.jsonLd ?? null,
    ]);
  }, [input]);

  useEffect(() => {
    if (input && signature) applyMetadata(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}

// ---------------------------------------------------------------------------

/** Site-wide Organization + WebSite + SearchAction + WebApplication graph. */
/** Injects the site-wide graph once per document. */
export function useSiteMetadata(): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    setJsonLd("site-metadata", siteJsonLdGraph());
  }, []);
}
// ---------------------------------------------------------------------------
// Entity hooks — the tags `/track/…`, `/artist/…`, `/playlist/…`, `/album/…`
// ---------------------------------------------------------------------------

export function useTrackMetadata(track: Track | undefined): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!track) return null;
    const title = `${track.title} — ${track.artist}`;
    const path = `/track/${encodeURIComponent(track.id)}`;
    const url = absoluteUrl(path);
    const image = ogImageUrl("track", track.id);
    const description = `“${track.title}” — ${track.artist}${track.genre ? ` (${track.genre})` : ""}. Kyumda bepul onlayn tinglang, so'nggi treklar va tegishli musiqa bilan davom ettiring.`;
    const keywords = unique([
      track.title,
      track.artist,
      `${track.title} ${track.artist}`,
      `${track.title} tinglash`,
      `${track.title} lyrics`,
      track.genre,
      ...(track.artists ?? []),
    ]);
    return {
      title,
      description,
      keywords,
      type: "music.song",
      path,
      image,
      jsonLd: [
        {
          "@type": "MusicRecording",
          "@id": `${url}#recording`,
          name: track.title,
          url,
          image,
          duration: isoDuration(track.duration_ms),
          genre: track.genre || undefined,
          byArtist: { "@type": "MusicGroup", name: track.artist, url: absoluteUrl(`/search?q=${encodeURIComponent(track.artist)}`) },
          inAlbum: track.album ? { "@type": "MusicAlbum", name: track.album } : undefined,
          potentialAction: { "@type": "ListenAction", target: url },
        },
        breadcrumb([
          { name: BRAND, url: SITE_URL },
          { name: track.artist, url: absoluteUrl(`/search?q=${encodeURIComponent(track.artist)}`) },
          { name: track.title, url },
        ]),
      ],
    };
  }, [track]);
  useSiteMetadata();
  usePageMetadata(payload);
}

export function useArtistMetadata(artist: Artist | undefined): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!artist) return null;
    const path = `/artist/${encodeURIComponent(artist.id)}`;
    const url = absoluteUrl(path);
    const image = ogImageUrl("artist", artist.id);
    const description = `${artist.name} — Kyumda tarixi, treklari va eng ko'p eshitilgan qo'shiqlarini bepul tinglang.`;
    return {
      title: artist.name,
      description,
      keywords: [artist.name, `${artist.name} treklari`, `${artist.name} musiqa`, `${artist.name} qo'shiqlari`],
      type: "profile",
      path,
      image,
      jsonLd: [
        {
          "@type": "MusicGroup",
          "@id": `${url}#artist`,
          name: artist.name,
          url,
          image,
          description,
          track: { "@type": "ItemList", numberOfItems: artist.track_count ?? undefined },
        },
        breadcrumb([
          { name: BRAND, url: SITE_URL },
          { name: artist.name, url },
        ]),
      ],
    };
  }, [artist]);
  useSiteMetadata();
  usePageMetadata(payload);
}

export function usePlaylistMetadata(playlist: Playlist | undefined): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!playlist) return null;
    const path = `/playlist/${encodeURIComponent(playlist.id)}`;
    const url = absoluteUrl(path);
    const image = ogImageUrl("playlist", playlist.id);
    const count = playlist.track_ids?.length ?? playlist.tracks?.length ?? 0;
    const description = playlist.description?.trim()
      ? `${playlist.name} — ${playlist.description.trim().slice(0, 200)}`
      : `“${playlist.name}” pleylistini Kyumda bepul tinglang: ${count} trek, bir bosishda.`;
    return {
      title: playlist.name,
      description,
      keywords: [playlist.name, `${playlist.name} pleylist`, "pleylist", "music playlist"],
      type: "music.playlist",
      path,
      image,
      jsonLd: [
        {
          "@type": "MusicPlaylist",
          "@id": `${url}#playlist`,
          name: playlist.name,
          url,
          image,
          description,
          numTracks: count || undefined,
          dateCreated: playlist.created_at ? new Date(playlist.created_at * 1000).toISOString() : undefined,
          dateModified: playlist.updated_at ? new Date(playlist.updated_at * 1000).toISOString() : undefined,
        },
        breadcrumb([
          { name: BRAND, url: SITE_URL },
          { name: playlist.name, url },
        ]),
      ],
    };
  }, [playlist]);
  useSiteMetadata();
  usePageMetadata(payload);
}

export function useAlbumMetadata(album: AlbumSeo | undefined, tracks?: Track[]): void {
  const payload = useMemo<PageMetadata | null>(() => {
    if (!album) return null;
    const path = `/album/${encodeURIComponent(album.id)}`;
    const url = absoluteUrl(path);
    const image = ogImageUrl("album", album.id);
    const description = `${album.name} — ${album.artist} albomi. Kyumda treklarni ketma-ket bepul tinglang.`;
    const totalMs = (tracks ?? []).reduce((sum, track) => sum + (track.duration_ms || 0), 0);
    return {
      title: `${album.name} — ${album.artist}`,
      description,
      keywords: [album.name, album.artist, `${album.name} albom`, `${album.artist} treklari`],
      type: "music.album",
      path,
      image,
      jsonLd: [
        {
          "@type": "MusicAlbum",
          "@id": `${url}#album`,
          name: album.name,
          url,
          image,
          description,
          byArtist: { "@type": "MusicGroup", name: album.artist },
          numTracks: (tracks ?? []).length || undefined,
          track: (tracks ?? []).slice(0, 50).map((track, index) => ({
            "@type": "MusicRecording",
            name: track.title,
            duration: isoDuration(track.duration_ms),
            position: index + 1,
            byArtist: { "@type": "MusicGroup", name: track.artist },
          })),
          timeRequired: isoDuration(totalMs),
        },
        breadcrumb([
          { name: BRAND, url: SITE_URL },
          { name: album.name, url },
        ]),
      ],
    };
  }, [album, tracks]);
  useSiteMetadata();
  usePageMetadata(payload);
}

/** `/genres` landing. */
export function useGenresMetadata(): void {
  const payload = useMemo<PageMetadata>(
    () => ({
      title: "Janrlar",
      description:
        "O'zbek, pop, lo-fi, hip-hop, jazz, rock va boshqa janrlar — kayfiyatga qarab tanlang va Kyumda onlayn tinglang.",
      keywords: ["janrlar", "music genres", "o'zbek pop", "lo-fi", "hip-hop", "jazz", "rock"],
      path: "/genres",
      image: absoluteUrl("/og/route-genres.png"),
      jsonLd: {
        "@type": "CollectionPage",
        name: `Janrlar · ${BRAND}`,
        url: absoluteUrl("/genres"),
      },
    }),
    [],
  );
  useSiteMetadata();
  usePageMetadata(payload);
}

/** A single `/genre/:slug` page. */
export function useGenreMetadata(name: string, slug: string, blurb?: string): void {
  const payload = useMemo<PageMetadata | null>(
    () => ({
      title: `${name} — treklar`,
      description: blurb
        ? `${name}: ${blurb} — Kyumda onlayn tinglang.`
        : `${name} janri bo'yicha treklar, reytinglar va mikslar — Kyumda onlayn tinglang.`,
      keywords: [name, `${name} musiqa`, `${name} treklari`, `${name} playlist`],
      path: `/genre/${encodeURIComponent(slug)}`,
      image: absoluteUrl(`/og/genre-${slug}.png`),
      jsonLd: {
        "@type": "CollectionPage",
        name: `${name} · ${BRAND}`,
        url: absoluteUrl(`/genre/${encodeURIComponent(slug)}`),
      },
    }),
    [name, slug, blurb],
  );
  useSiteMetadata();
  usePageMetadata(payload);
}

/** Genre name lookup shared by the genre client view and its metadata. */
export function genreLabel(genres: Record<string, string>, slug: string): string {
  return genres[slug] ?? slug.replace(/-/g, " ");
}

export function genreFromGenre(genre: Genre): string {
  return genre.name_uz || genre.name_en || genre.slug;
}
