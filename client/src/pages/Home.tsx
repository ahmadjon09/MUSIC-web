import { t } from '../lib/i18n';
import { Pause, Play, RefreshCw, Search, Sparkles } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { flattenTracks, useCharts, useGenres, usePicks, type PickSignals } from '../data/queries';
import { api } from '../lib/api';
import { formatCount, formatDuration } from '../lib/format';
import { topGenres } from '../lib/genre';
import { clearSnapshots } from '../lib/listening-cache';
import { artistPath, trackPath } from '../lib/nav';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { Artwork } from '../ui/Artwork';
import { buttonClasses } from '../ui/Button';
import { IconButton } from '../ui/Button';
import { Aura } from '../ui/Aura';
import { Avatar } from '../ui/Avatar';
import { useArtworkAura } from '../ui/aura';
import { GenreTile } from '../ui/Cards';
import { LikeButton } from '../ui/LikeButton';
import { MoodMixer } from '../ui/MoodMixer';
import { PageHeader, usePageTitle } from '../ui/Page';
import { PullToRefresh } from '../ui/PullToRefresh';
import { Shelf, ShelfItem } from '../ui/Shelf';
import { ErrorState } from '../ui/States';
import { CardSkeleton, TrackCard } from '../ui/TrackCard';
import { Equalizer } from '../ui/TrackRow';
import { usePlayFrom } from '../ui/TrackList';
import type { Track } from '../lib/types';

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 5 ? t('Still up?') : hour < 12 ? t('Good morning') : hour < 18 ? t('Good afternoon') : t('Good evening');
}

/** A compact tile for "jump back in": a small cover and a title, one tap to play. */
function QuickTile({ track, onPlay }: { track: Track; onPlay: () => void }) {
  const isCurrent = usePlayer((s) => s.queue[s.index]?.id === track.id);
  const isPlaying = usePlayer((s) => s.isPlaying);
  return (
    <button
      type="button"
      onClick={onPlay}
      data-testid="play-tile"
      className="group relative flex h-16 w-full min-w-0 items-center gap-3 overflow-hidden rounded-lg bg-surface-2 pr-3 text-left shadow-1 transition-[background-color,transform] hover:bg-surface-3 active:scale-[0.99]"
    >
      <Artwork art={track.artwork} seed={track.id} sizes="64px" className="size-16 shrink-0 rounded-none" />
      <span className="min-w-0 flex-1">
        <span className={`line-clamp-2 text-[13.5px] font-semibold leading-tight ${isCurrent ? 'text-accent-text' : ''}`}>{track.title}</span>
        <span className="mt-0.5 block truncate text-[12px] text-ink-2">{track.artist.username}</span>
      </span>
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-accent-ink opacity-0 shadow-2 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        {isCurrent && isPlaying ? <Equalizer playing /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
      </span>
      <span className="sr-only">{t(', play')}</span>
    </button>
  );
}

function Featured({ track, onPlay }: { track: Track; onPlay: () => void }) {
  const isCurrent = usePlayer((s) => s.queue[s.index]?.id === track.id);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const aura = useArtworkAura(track.artwork, track.id);
  return (
    <section
      aria-labelledby="featured-title"
      className="music-featured relative overflow-hidden rounded-[28px] border border-line bg-surface-1 p-4 shadow-2 sm:p-6"
    >
      <Aura color={aura} seed={track.id} intensity={0.5} />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/10 to-transparent" />
      <div className="relative flex items-center gap-4 sm:gap-6">
        <div className="relative shrink-0">
          <span
            aria-hidden
            className="vinyl left-[24%] top-[-6%] hidden w-[86%] sm:block"
            data-spinning={isCurrent && isPlaying ? 'true' : 'false'}
            style={{ animationDelay: '-5s' }}
          />
          <button
            type="button"
            onClick={onPlay}
            aria-label={t('Play featured track')}
            className="group relative z-10 block shrink-0 overflow-hidden rounded-xl shadow-3 ring-1 ring-white/10"
          >
            <Artwork art={track.artwork} seed={track.id} priority sizes="(min-width: 1024px) 176px, (min-width: 640px) 136px, 116px" className="size-[116px] rounded-xl sm:size-[136px] lg:size-[176px]" />
            <span aria-hidden className="absolute inset-0 grid place-items-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              {isCurrent && isPlaying ? <Pause size={28} fill="currentColor" className="text-white" /> : <Play size={28} fill="currentColor" className="ml-1 text-white" />}
            </span>
          </button>
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.16em] text-accent-text">
            <Sparkles size={12} aria-hidden /> {t('Featured today')}
          </p>
          <h2 id="featured-title" className="mt-1 line-clamp-2 text-[21px] font-bold leading-tight tracking-tight sm:mt-1.5 sm:text-[28px] lg:text-[34px]">
            <Link to={trackPath(track)} className="-my-2.5 inline-block py-2.5 hover:underline">{track.title}</Link>
          </h2>
          <Link to={artistPath(track.artist)} className="-my-2 mt-0.5 inline-flex min-h-11 max-w-full items-center truncate text-[13px] font-medium text-ink-1 hover:text-ink-0 hover:underline">
            {track.artist.username}
          </Link>
          <p className="mt-1 text-[11.5px] text-ink-2">
            {[track.genre, formatDuration(track.duration_ms), track.playback_count > 0 ? `${formatCount(track.playback_count)} ${t('plays')}` : null].filter(Boolean).join(' · ')}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={onPlay} disabled={!track.playable} className={buttonClasses({ variant: 'primary', className: 'h-10 min-h-10 px-4 text-[13px]' })}>
              {isCurrent && isPlaying ? <Pause size={15} fill="currentColor" aria-hidden /> : <Play size={15} fill="currentColor" aria-hidden />}
              {isCurrent && isPlaying ? t('Pause') : t('Play')}
            </button>
            <LikeButton track={track} size={22} />
          </div>
        </div>
      </div>
      <div aria-hidden className="pointer-events-none absolute bottom-5 right-5 hidden items-end gap-1 text-white/25 lg:flex">
        {[14, 24, 10, 30, 18, 36, 22, 12, 28, 16, 32, 20].map((height, index) => (
          <span key={index} className="w-1 rounded-full bg-current" style={{ height, animation: `equalize ${1.3 + index * 0.07}s ease-in-out ${index * 0.1}s infinite` }} />
        ))}
      </div>
    </section>
  );
}

function TrackShelf({ title, to, tracks, label, href, loading, eager, lazy }: { title: string; to?: string; tracks: Track[]; label: string; href: string; loading?: boolean; eager?: boolean; lazy?: boolean }) {
  const play = usePlayFrom(tracks, label, href);
  if (!loading && tracks.length === 0) return null;
  return (
    <div className={lazy ? 'section-lazy' : undefined}>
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
    </div>
  );
}

export default function Home() {
  usePageTitle('', {
    description: 'Auralis is a fast, free music player: stream the charts, discover new artists, identify a song with your microphone and keep your library everywhere.',
    keywords: ['listen to music online', 'free music player', 'music charts', 'song recognition', 'Uzbek music', 'discover music'],
    path: '/',
  });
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
  const catalogue = useMemo(() => flattenTracks(charts.data), [charts.data]);
  const trending = useMemo(() => catalogue.slice(0, 14), [catalogue]);
  const playQuick = usePlayFrom(quick, t('Jump back in'), '/');
  const playTrending = usePlayFrom(trending, t('Trending now'), '/charts');
  const empty = hydrated && quick.length === 0;
  const featured = trending[0];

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
        sub={personal ? t('Your soundtrack, picked from what you actually play.') : t('Music, everywhere. Start with what is playing right now.')}
        actions={
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => open('search')}
              className="mr-1 hidden h-11 min-w-[200px] items-center gap-2 rounded-full border border-line bg-surface-1 px-4 text-[13px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-ink-0 md:flex"
            >
              <Search size={17} aria-hidden />
              <span className="flex-1 text-left">{t('Search')}</span>
              <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-sans text-[10.5px] font-semibold text-ink-2">⌘K</kbd>
            </button>
            <IconButton label={t('Search')} onClick={() => open('search')} className="md:hidden">
              <Search size={24} aria-hidden />
            </IconButton>
            <Link to="/profile" aria-label={user ? t('Profile: {v0}', { v0: user.display_name }) : t('Sign in or profile')} className="tap">
              <Avatar size={30} />
            </Link>
          </div>
        }
      />

      <section className="discovery-hero relative mx-4 mt-3 overflow-hidden rounded-[30px]" aria-labelledby="discovery-title" data-testid="discovery-hero">
        <img src="/images/listening-room.jpg" alt="" aria-hidden className="discovery-hero-image absolute inset-0 size-full object-cover" />
        <div aria-hidden className="discovery-hero-shade absolute inset-0" />
        <div aria-hidden className="discovery-orbit absolute -right-10 -top-16 size-64 rounded-full border border-white/15 sm:right-8 sm:top-[-5rem] sm:size-80" />
        <div aria-hidden className="discovery-orbit discovery-orbit--inner absolute -right-2 top-[-2rem] size-48 rounded-full border border-white/10 sm:right-16 sm:top-[-3rem] sm:size-64" />
        <div className="discovery-hero-content relative z-10 flex min-h-[320px] max-w-2xl flex-col items-start justify-end px-5 pb-6 pt-16 sm:min-h-[360px] sm:px-8 sm:pb-9 lg:min-h-[390px] lg:px-11">
          <p className="discovery-kicker mb-3 inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/25 px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-[0.2em] text-white/90 backdrop-blur-md">
            <Sparkles size={13} aria-hidden /> {t('Welcome to Auralis')}
          </p>
          <h2 id="discovery-title" className="max-w-xl text-[38px] font-black leading-[0.98] tracking-[-0.055em] text-white sm:text-[54px] lg:text-[64px]">
            {t('A sound for every mood.')}
          </h2>
          <p className="mt-3 max-w-lg text-[14px] leading-relaxed text-white/80 sm:text-[16px]">
            {t('Music, everywhere. Start with what is playing right now.')}
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link to="/search" className={buttonClasses({ variant: 'primary', className: 'hero-cta min-h-12 rounded-full px-5 font-bold' })}>
              <Search size={17} aria-hidden /> {t('Find music')}
            </Link>
            <Link to="/recognize" className="hero-cta-secondary inline-flex min-h-12 items-center gap-2 rounded-full border border-white/25 bg-white/10 px-5 text-[14px] font-bold text-white backdrop-blur-md transition hover:bg-white/20">
              <Play size={16} fill="currentColor" aria-hidden /> {t('Listen')}
            </Link>
          </div>
        </div>
        <div aria-hidden className="discovery-equalizer absolute bottom-8 right-8 hidden items-end gap-1 sm:flex">
          {[18, 32, 12, 44, 24, 54, 28, 42, 16, 34, 22, 48].map((height, index) => (
            <span key={index} style={{ height, animationDelay: `${index * -0.13}s` }} />
          ))}
        </div>
      </section>

      {featured && (
        <div className="mx-4 mt-5 grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
          <Featured track={featured} onPlay={() => playTrending(0)} />
          {trending.length > 1 && (
            <aside aria-label={t('Next in the charts')} className="hidden flex-col rounded-3xl border border-line bg-surface-1 p-3 shadow-2 lg:flex">
              <div className="flex items-center justify-between px-1.5 pb-1 pt-1">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-ink-2">{t('Next in the charts')}</p>
                <Link to="/charts" className="-mr-2 inline-flex min-h-11 items-center rounded-full px-2 text-[12px] font-semibold text-ink-1 hover:text-ink-0">{t('See all')}</Link>
              </div>
              <div className="flex flex-1 flex-col justify-center gap-0.5">
                {trending.slice(1, 4).map((track, i) => (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => playTrending(i + 1)}
                    className="group flex min-h-14 items-center gap-2.5 rounded-xl px-1.5 text-left transition-colors hover:bg-surface-2"
                  >
                    <span className="w-4 shrink-0 text-center text-[13px] font-bold tabular-nums text-ink-2">{i + 2}</span>
                    <span className="relative shrink-0">
                      <Artwork art={track.artwork} seed={track.id} sizes="44px" className="size-11 rounded-lg" />
                      <span aria-hidden className="absolute inset-0 grid place-items-center rounded-lg bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                        <Play size={15} fill="currentColor" className="ml-0.5 text-white" />
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold leading-snug">{track.title}</span>
                      <span className="block truncate text-[11.5px] text-ink-2">{track.artist.username}</span>
                    </span>
                    {track.playback_count > 0 && <span className="shrink-0 text-[10.5px] tabular-nums text-ink-2">{formatCount(track.playback_count)}</span>}
                  </button>
                ))}
              </div>
            </aside>
          )}
        </div>
      )}

      <MoodMixer tracks={catalogue} />

      {empty && (
        <section className="mx-4 mt-4 rounded-2xl border border-line bg-surface-1 p-5">
          <h2 className="text-[19px] font-bold">{t('Welcome to Auralis')}</h2>
          <p className="mt-1.5 text-[15px] leading-relaxed text-ink-1">
            {t('Search for a song, or hold your phone up to music and let us name it. Everything you play and like builds your own picks.')}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link to="/search" className={buttonClasses({ variant: 'primary' })}>
              {t('Find music')}
            </Link>
            <Link to="/recognize" className={buttonClasses({ variant: 'secondary' })}>
              {t('Identify a song')}
            </Link>
          </div>
        </section>
      )}

      {quick.length > 0 && (
        <section aria-label={t('Jump back in')} className="mt-5 px-4">
          <div className="mb-2.5 flex items-end justify-between gap-3">
            <h2 className="text-[20px] font-bold leading-tight tracking-tight">{t('Jump back in')}</h2>
            <Link to="/library?tab=history" className="inline-flex min-h-11 items-center rounded-full px-2 text-[13px] font-semibold text-ink-1 hover:text-ink-0">
              {t('See all')}
            </Link>
          </div>
          <ul className={quick.length === 1 ? 'grid grid-cols-1 gap-2 lg:grid-cols-3' : 'grid grid-cols-2 gap-2 lg:grid-cols-3'}>
            {quick.map((track, i) => (
              <li key={track.id} className="min-w-0">
                <QuickTile track={track} onPlay={() => playQuick(i)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {personal && (
        <div className="section-lazy">
          <section className="mt-8" aria-labelledby="picks-title">
            <div className="mb-3 flex items-center justify-between gap-3 px-4">
              <div className="min-w-0">
                <h2 id="picks-title" className="text-[20px] font-bold leading-tight tracking-tight">
                  {t('Picked for you')}
                </h2>
                <p className="text-[13px] text-ink-2">
                  {signals.genres.length > 0
                    ? t('Because you keep playing {v0}', { v0: signals.genres.slice(0, 2).map((genre) => t(genre)).join(t(' and ')) })
                    : t('Based on your listening')}
                </p>
              </div>
              <IconButton
                label={t('Refresh picks')}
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
        </div>
      )}

      {charts.isError && trending.length === 0 ? (
        <div className="mt-7 px-4">
          <ErrorState error={charts.error} onRetry={() => void charts.refetch()} />
        </div>
      ) : (
        <TrackShelf title={t('Trending now')} to="/charts" tracks={trending} label={t('Trending now')} href="/charts" loading={charts.isPending} eager />
      )}

      {(genres.data?.length ?? 0) > 0 && (
        <div className="section-lazy">
          <section className="mt-8 px-4" aria-labelledby="genres-title">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 id="genres-title" className="text-[20px] font-bold tracking-tight">
                  {t('Browse genres')}
                </h2>
                <p className="text-[13px] text-ink-2">{t('A sound for every mood.')}</p>
              </div>
              <Link to="/genres" className="-mr-2 inline-flex min-h-11 items-center rounded-full px-2 text-[14px] font-semibold text-ink-1 hover:text-ink-0">
                {t('See all')}
              </Link>
            </div>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {genres.data!.slice(0, 8).map((genre) => (
                <li key={genre.slug}>
                  <GenreTile genre={genre} />
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}

      <div className="section-lazy">
        <TrackShelf title={t('Recently played')} to="/library?tab=history" tracks={recent.slice(0, 14)} label={t('Recently played')} href="/library" />
      </div>
    </div>
  );
}

function PicksRow({ tracks, loading }: { tracks: Track[]; loading: boolean }) {
  const play = usePlayFrom(tracks, t('Picked for you'), '/');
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
