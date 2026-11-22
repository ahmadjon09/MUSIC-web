import { t } from '../lib/i18n';
import { RefreshCw, Search } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { flattenTracks, useCharts, useGenres, usePicks, type PickSignals } from '../data/queries';
import { api } from '../lib/api';
import { topGenres } from '../lib/genre';
import { clearSnapshots } from '../lib/listening-cache';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { Artwork } from '../ui/Artwork';
import { buttonClasses, IconButton } from '../ui/Button';
import { Avatar } from '../ui/Avatar';
import { GenreTile } from '../ui/Cards';
import { PageHeader, usePageTitle } from '../ui/Page';
import { PullToRefresh } from '../ui/PullToRefresh';
import { Shelf, ShelfItem } from '../ui/Shelf';
import { ErrorState } from '../ui/States';
import { CardSkeleton, TrackCard } from '../ui/TrackCard';
import { usePlayFrom } from '../ui/TrackList';
import type { Track } from '../lib/types';

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 5 ? t("Still up?") : hour < 12 ? t("Good morning") : hour < 18 ? t("Good afternoon") : t("Good evening");
}

/** A compact tile for "jump back in": a small cover and a title, one tap to play. */
function QuickTile({ track, onPlay }: { track: Track; onPlay: () => void }) {
  const isCurrent = usePlayer((s) => s.queue[s.index]?.id === track.id);
  return (
    <button type="button" onClick={onPlay} data-testid="play-tile" className="flex h-14 w-full min-w-0 items-center gap-3 overflow-hidden rounded-md bg-surface-2 pr-3 text-left transition-colors hover:bg-surface-3 active:bg-surface-3">
      <Artwork art={track.artwork} seed={track.id} sizes="56px" className="size-14 shrink-0 rounded-none" />
      <span className={`line-clamp-2 min-w-0 text-[13.5px] font-semibold leading-tight ${isCurrent ? 'text-accent-text' : ''}`}>{track.title}</span>
      <span className="sr-only">{t(", play")}</span>
    </button>
  );
}

function TrackShelf({ title, to, tracks, label, href, loading, eager }: { title: string; to?: string; tracks: Track[]; label: string; href: string; loading?: boolean; eager?: boolean }) {
  const play = usePlayFrom(tracks, label, href);
  if (!loading && tracks.length === 0) return null;
  return (
    <Shelf title={title} to={to}>
      {loading
        ? Array.from({ length: 5 }, (_, i) => (
            <ShelfItem key={i}>
              <CardSkeleton />
            </ShelfItem>
          ))
        : tracks.map((track, i) => (
            <ShelfItem key={track.id}>
              <TrackCard track={track} onPlay={() => play(i)} priority={eager && i < 3} />
            </ShelfItem>
          ))}
    </Shelf>
  );
}

export default function Home() {
  usePageTitle('');
  const { open } = useModals();
  const user = useAccount((s) => s.user);
  const liked = useLibrary((s) => s.liked);
  const history = useLibrary((s) => s.history);
  const known = useLibrary((s) => s.tracks);
  const hydrated = useLibrary((s) => s.hydrated);

  const recent = useMemo(() => history.map((entry) => known[entry.id] ?? liked[entry.id]).filter((t): t is Track => Boolean(t)), [history, known, liked]);
  const quick = useMemo(() => {
    const merged = [...recent.slice(0, 6)];
    for (const track of Object.values(liked)) if (merged.length < 6 && !merged.some((t) => t.id === track.id)) merged.push(track);
    return merged.slice(0, 6);
  }, [recent, liked]);

  const signals = useMemo<PickSignals>(() => {
    const likedTracks = Object.values(liked);
    const seeds = [...new Set([...recent.slice(0, 3).map((t) => t.id), ...likedTracks.map((t) => t.id)])].slice(0, 6);
    return {
      seeds,
      genres: topGenres(likedTracks.map((t) => t.genre), recent.slice(0, 20).map((t) => t.genre)),
      exclude: [...new Set([...Object.keys(liked), ...history.map((e) => e.id)])].slice(0, 120),
    };
  }, [liked, recent, history]);

  const charts = useCharts();
  const genres = useGenres();
  const personal = hydrated && (signals.seeds.length > 0 || Boolean(user));
  const picks = usePicks(signals, personal);
  const trending = useMemo(() => flattenTracks(charts.data).slice(0, 14), [charts.data]);
  const playQuick = usePlayFrom(quick, t("Jump back in"), '/');
  const empty = hydrated && quick.length === 0;

  const refreshAll = async () => {
    if (user) await api.feed(true).catch(() => undefined);
    clearSnapshots('auralis.picks');
    await Promise.allSettled([charts.refetch(), genres.refetch(), personal ? picks.refetch() : Promise.resolve()]);
  };

  return (
    <div>
      <PullToRefresh onRefresh={refreshAll} />
      <PageHeader
        title={user ? `${greeting()}, ${user.display_name}` : greeting()}
        actions={
          <div className="flex items-center md:hidden">
            <IconButton label={t("Search")} onClick={() => open('search')}>
              <Search size={24} aria-hidden />
            </IconButton>
            <Link to="/profile" aria-label={user ? t("Profile: {v0}", { v0: user.display_name }) : t("Sign in or profile")} className="tap">
              <Avatar size={30} />
            </Link>
          </div>
        }
      />

      {empty && (
        <section className="mx-4 mt-1 rounded-2xl bg-surface-2 p-5">
          <h2 className="text-[19px] font-bold">{t("Welcome to Auralis")}</h2>
          <p className="mt-1.5 text-[15px] leading-relaxed text-ink-1">{t("Search for a song, or hold your phone up to music and let us name it. Everything you play and like builds your own picks.")}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link to="/search" className={buttonClasses({ variant: 'primary' })}>
              {t("Find music")}</Link>
            <Link to="/recognize" className={buttonClasses({ variant: 'secondary' })}>
              {t("Identify a song")}</Link>
          </div>
        </section>
      )}

      {quick.length > 0 && (
        <section aria-label={t("Jump back in")} className="mt-1 px-4">
          <ul className="grid grid-cols-2 gap-2 lg:grid-cols-3">
            {quick.map((track, i) => (
              <li key={track.id} className="min-w-0">
                <QuickTile track={track} onPlay={() => playQuick(i)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {personal && (
        <section className="mt-7" aria-labelledby="picks-title">
          <div className="mb-3 flex items-center justify-between gap-3 px-4">
            <div className="min-w-0">
              <h2 id="picks-title" className="text-[20px] font-bold leading-tight tracking-tight">
                {t("Picked for you")}</h2>
              <p className="text-[13px] text-ink-2">{signals.genres.length > 0 ? t("Because you keep playing {v0}", { v0: signals.genres.slice(0, 2).map((genre) => t(genre)).join(t(' and ')) }) : t("Based on your listening")}</p>
            </div>
            <IconButton
              label={t("Refresh picks")}
              disabled={picks.isFetching}
              onClick={async () => {
                if (user) await api.feed(true).catch(() => undefined);
                clearSnapshots('auralis.picks');
                void picks.refetch();
              }}
            >
              <RefreshCw size={20} className={picks.isFetching ? 'animate-spin' : ''} aria-hidden />
            </IconButton>
          </div>
          {picks.isError && !picks.data ? (
            <div className="px-4">
              <ErrorState error={picks.error} onRetry={() => void picks.refetch()} compact />
            </div>
          ) : (
            <PicksRow tracks={picks.data ?? []} loading={picks.isPending} />
          )}
        </section>
      )}

      {charts.isError && trending.length === 0 ? (
        <div className="mt-7 px-4">
          <ErrorState error={charts.error} onRetry={() => void charts.refetch()} />
        </div>
      ) : (
        <TrackShelf title={t("Trending now")} to="/charts" tracks={trending} label={t("Trending now")} href="/charts" loading={charts.isPending} eager />
      )}

      {(genres.data?.length ?? 0) > 0 && (
        <section className="mt-8 px-4" aria-labelledby="genres-title">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="genres-title" className="text-[20px] font-bold tracking-tight">
              {t("Browse genres")}</h2>
            <Link to="/genres" className="-mr-2 inline-flex min-h-11 items-center rounded-full px-2 text-[14px] font-semibold text-ink-1 hover:text-ink-0">
              {t("See all")}</Link>
          </div>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {genres.data!.slice(0, 6).map((genre) => (
              <li key={genre.slug}>
                <GenreTile genre={genre} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <TrackShelf title={t("Recently played")} to="/library?tab=history" tracks={recent.slice(0, 14)} label={t("Recently played")} href="/library" />
    </div>
  );
}

function PicksRow({ tracks, loading }: { tracks: Track[]; loading: boolean }) {
  const play = usePlayFrom(tracks, t("Picked for you"), '/');
  return (
    <div className="hscroll scroll-px-4 gap-3 px-4 pb-1" role="list">
      {loading
        ? Array.from({ length: 5 }, (_, i) => (
            <ShelfItem key={i}>
              <CardSkeleton />
            </ShelfItem>
          ))
        : tracks.map((track, i) => (
            <ShelfItem key={track.id}>
              <TrackCard track={track} onPlay={() => play(i)} />
            </ShelfItem>
          ))}
    </div>
  );
}
