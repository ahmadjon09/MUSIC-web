/**
 * Two rows built from this browser's own listening, not from a global chart.
 *
 * The server cannot see a listener's history (it lives in localStorage), so the
 * home page ships day-rotated genre rows and this island adds the part that is
 * actually personal:
 *
 *   1. "More like <artist>"  — neighbours of the last track played.
 *   2. "Still <genre>"       — the genre this listener keeps returning to.
 *
 * Both are silent when there is no history, and whichever comes back empty is
 * simply not rendered: a row with a hole in it looks broken, and the page
 * already has enough for a first-time visitor.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useLibrary } from '../stores/library';
import { topGenres } from '../lib/genre';
import { TrackRow } from '../components/TrackRow';
import type { Genre, Track } from '../lib/types';

const EXCLUDE_LIMIT = 120;
const ROW_SIZE = 12;
const MIN_ROW = 3;

interface Row {
  key: string;
  title: string;
  hint?: string;
  href: string;
  tracks: Track[];
}

export default function PersonalShelves() {
  const history = useLibrary((state) => state.history);
  const known = useLibrary((state) => state.tracks);
  const liked = useLibrary((state) => state.liked);

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const signatureRef = useRef('');

  // History is client-only: wait for it before deciding what to ask for.
  useEffect(() => {
    useLibrary.getState().hydrate();
  }, []);

  const signals = useMemo(() => {
    const played = history.map((entry) => known[entry.id]).filter((track): track is Track => Boolean(track));
    const likedTracks = Object.values(liked);
    const genres = topGenres(
      likedTracks.map((track) => track.genre),
      played.map((track) => track.genre),
      2,
    );
    const exclude = [
      ...new Set([...Object.keys(liked), ...history.map((entry) => entry.id), ...Object.keys(known)]),
    ].slice(0, EXCLUDE_LIMIT);
    return { last: played[0] ?? null, genres, exclude };
  }, [history, known, liked]);

  const signature = `${signals.last?.id ?? ''}|${signals.genres.join(',')}`;

  useEffect(() => {
    const hasSignal = Boolean(signals.last) || signals.genres.length > 0;
    if (!hasSignal) {
      setLoading(false);
      setRows([]);
      return;
    }
    if (signature === signatureRef.current) return;
    signatureRef.current = signature;

    const controller = new AbortController();
    const excluded = new Set(signals.exclude);
    setLoading(true);

    const fresh = (tracks: Track[]) =>
      tracks.filter((track) => !excluded.has(track.id)).slice(0, ROW_SIZE);

    const build = async (): Promise<Row[]> => {
      const [related, genres] = await Promise.all([
        signals.last
          ? api
              .related(signals.last.id, ROW_SIZE + 8)
              .then((page) => page.items)
              .catch(() => [] as Track[])
          : Promise.resolve([] as Track[]),
        api.genres().catch(() => [] as Genre[]),
      ]);

      const rows: Row[] = [];

      if (signals.last && fresh(related).length >= MIN_ROW) {
        rows.push({
          key: 'related',
          title: `More like ${signals.last.artist.username}`,
          hint: `Because you played “${signals.last.title}”`,
          href: `/artist/${signals.last.artist.id}-${signals.last.artist.permalink || 'artist'}`,
          tracks: fresh(related),
        });
      }

      const slug = signals.genres[0];
      if (slug) {
        const genre = genres.find((candidate) => candidate.slug === slug);
        const name = genre?.name ?? slug.replace(/-/g, ' ');
        const page = await api.genre(slug, ROW_SIZE + 8).catch(() => null);
        const tracks = page ? fresh(page.items) : [];
        if (tracks.length >= MIN_ROW) {
          rows.push({
            key: `genre-${slug}`,
            title: `${name}, still`,
            hint: 'The genre you keep coming back to',
            href: `/genre/${slug}`,
            tracks,
          });
        }
      }

      return rows;
    };

    void build().then((next) => {
      if (controller.signal.aborted) return;
      setRows(next);
      setLoading(false);
    });

    return () => controller.abort();
  }, [signature, signals.last, signals.genres, signals.exclude]);

  if (!loading && rows.length === 0) return null;

  return (
    <div aria-live="polite">
      {rows.map((row) => (
        <TrackRow key={row.key} title={row.title} hint={row.hint} href={row.href} tracks={row.tracks} label={row.title} />
      ))}
      {loading && rows.length === 0 && (
        <TrackRow title="Picking up where you left off" tracks={[]} label="Loading" loading />
      )}
    </div>
  );
}
