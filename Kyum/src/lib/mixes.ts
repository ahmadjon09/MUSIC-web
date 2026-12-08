/**
 * Auto-generated playlists — the "Daily Mix" shelf, computed where the data
 * already is (the browser), from the two things the listener actually has:
 * their history and their likes. Pure functions, so the rules are testable
 * and the same inputs always produce the same shelf.
 */

import type { Track } from "./types";

export interface HistoryEntry {
  id: string;
  at: number;
}

export interface Mix {
  id: string;
  title: string;
  description: string;
  tracks: Track[];
}

const DAY = 24 * 60 * 60;

function artistKey(track: Track): string {
  return (track.artist || "").trim().toLowerCase();
}

function genreKey(track: Track): string {
  return (track.genre || "").trim().toLowerCase();
}

/**
 * Daily Mix: the genres and artists the listener keeps coming back to,
 * minus anything played in the last day (yesterday's mix must not repeat
 * today's listening), best-rated first by in-pool popularity.
 */
export function buildDailyMix(pool: Track[], history: HistoryEntry[], now = Date.now() / 1000): Mix {
  const recent = new Set(history.filter((entry) => now - entry.at < DAY).map((entry) => entry.id));
  const genreCount = new Map<string, number>();
  const artistCount = new Map<string, number>();
  for (const entry of history) {
    const track = pool.find((candidate) => candidate.id === entry.id);
    if (!track) continue;
    const genre = genreKey(track);
    if (genre) genreCount.set(genre, (genreCount.get(genre) ?? 0) + 1);
    const artist = artistKey(track);
    if (artist) artistCount.set(artist, (artistCount.get(artist) ?? 0) + 1);
  }

  const scored = pool
    .filter((track) => !recent.has(track.id))
    .map((track) => {
      const genreScore = genreCount.get(genreKey(track)) ?? 0;
      const artistScore = (artistCount.get(artistKey(track)) ?? 0) * 2;
      const popularity = Math.log10(1 + (track.plays ?? 0));
      const fresh = track.created_at && now - track.created_at < 30 * DAY ? 0.5 : 0;
      return { track, score: genreScore * 3 + artistScore + popularity + fresh };
    })
    .sort((a, b) => b.score - a.score);

  // Never all-in on one artist: at most 3 in a row, then rotate.
  const picked: Track[] = [];
  const perArtist = new Map<string, number>();
  for (const { track } of scored) {
    const artist = artistKey(track);
    if ((perArtist.get(artist) ?? 0) >= 3) continue;
    perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1);
    picked.push(track);
    if (picked.length >= 30) break;
  }

  return {
    id: "daily-mix",
    title: "Kunlik mix",
    description: "Sevgan janrlaring asosida, bugun yangilangan holda",
    tracks: picked,
  };
}

/**
 * New Discoveries: from the pool, anything the listener has NOT played yet,
 * newest first, with deep cuts (fewer plays) preferred over chart giants —
 * the shelf exists to widen taste, not to repeat the charts.
 */
export function buildDiscoveries(pool: Track[], history: HistoryEntry[], now = Date.now() / 1000): Mix {
  const heard = new Set(history.map((entry) => entry.id));
  const tracks = pool
    .filter((track) => !heard.has(track.id))
    .map((track) => {
      const fresh = track.created_at && now - track.created_at < 30 * 24 * 3600 ? 4 : 0;
      return {
        track,
        score: (track.created_at ?? 0) * 0.001 - Math.log10(1 + (track.plays ?? 0)) * 2 + fresh,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 24)
    .map((entry) => entry.track);

  return {
    id: "discoveries",
    title: "Yangi kashfiyotlar",
    description: "Hali eshitmaganlaring — yangi va kam taniqli treklar",
    tracks,
  };
}

/** On Repeat: the likes, most recent first — the comfort shelf. */
export function buildOnRepeat(pool: Track[], likes: Record<string, number>): Mix {
  const tracks = Object.entries(likes)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => pool.find((track) => track.id === id))
    .filter((track): track is Track => Boolean(track))
    .slice(0, 30);

  return {
    id: "on-repeat",
    title: "Takrorlashda",
    description: "Yoqqanlaring — eng yangilaridan boshlab",
    tracks,
  };
}

/** All mixes for the home page, in shelf order; empty shelves are dropped. */
export function buildMixes(pool: Track[], history: HistoryEntry[], likes: Record<string, number>, now?: number): Mix[] {
  return [buildDailyMix(pool, history, now), buildDiscoveries(pool, history, now), buildOnRepeat(pool, likes)].filter(
    (mix) => mix.tracks.length > 0,
  );
}
