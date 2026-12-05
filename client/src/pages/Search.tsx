import { t } from '../lib/i18n';
import { ArrowRight, BadgeCheck, Clock, Search as SearchIcon, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { flattenItems, flattenTracks, useCharts, useGenres, useSearchArtists, useSearchPlaylists, useSearchTracks } from '../data/queries';
import { useLibrary } from '../stores/library';
import { ArtistCard, GenreTile, PlaylistCard } from '../ui/Cards';
import { PageHero, usePageTitle } from '../ui/Page';
import { Segmented } from '../ui/Segmented';
import { EmptyState, ErrorState } from '../ui/States';
import { Skeleton } from '../ui/Spinner';
import { Artwork } from '../ui/Artwork';
import { artistPath } from '../lib/nav';
import type { ArtistRef } from '../lib/types';
import { TrackQueryList, usePlayFrom } from '../ui/TrackList';
import { TrackCard } from '../ui/TrackCard';
import { useArtworkAura } from '../ui/aura';
import { ownImage } from '../lib/sanitize';
import type { InfiniteData } from '@tanstack/react-query';
import type { UseInfiniteQueryResult } from '@tanstack/react-query';

type Kind = 'tracks' | 'artists' | 'playlists';
const KINDS: readonly { value: Kind; label: string }[] = [
  { value: 'tracks', label: 'Songs' },
  { value: 'artists', label: 'Artists' },
  { value: 'playlists', label: 'Playlists' },
];

function GridResults<T extends { id: string }>({ query, render, empty }: { query: UseInfiniteQueryResult<InfiniteData<{ items: T[]; next_cursor: string | null }>, Error>; render: (item: T) => React.ReactNode; empty: string }) {
  const items = useMemo(() => flattenItems(query.data), [query.data]);
  if (query.isPending && query.fetchStatus !== 'idle') {
    return (
      <div className="grid grid-cols-2 gap-4 px-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="aspect-square w-full" />
        ))}
      </div>
    );
  }
  if (query.isError && items.length === 0) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (items.length === 0) return <EmptyState title={t("No matches")} body={empty} />;
  return (
    <div className="px-4">
      <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {items.map((item) => (
          <li key={item.id} className="min-w-0">
            {render(item)}
          </li>
        ))}
      </ul>
      {query.hasNextPage && (
        <div className="grid place-items-center py-6">
          <button type="button" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage} className="min-h-11 rounded-full px-6 text-[14px] font-semibold text-accent-text hover:bg-surface-2 disabled:opacity-50">
            {query.isFetchingNextPage ? t("Loading…") : t("Show more")}
          </button>
        </div>
      )}
    </div>
  );
}

function ArtistRefCard({ artist }: { artist: ArtistRef }) {
  return (
    <Link to={artistPath(artist)} className="group flex min-w-0 flex-col items-center rounded-2xl p-2 text-center transition-colors hover:bg-surface-2/70">
      <Artwork
        art={{ small: artist.avatar_url, medium: artist.avatar_url, large: artist.avatar_url }}
        seed={`artist-${artist.id}`}
        round
        sizes="140px"
        className="w-full ring-2 ring-transparent transition-shadow group-hover:ring-line-strong"
      />
      <span className="mt-2 flex w-full items-center justify-center gap-1 text-[13.5px] font-semibold">
        <span className="truncate">{artist.username}</span>
        {artist.verified && <BadgeCheck size={14} aria-hidden className="shrink-0 text-accent-text" />}
      </span>
      <span className="text-[11.5px] text-ink-2">{t('Artist')}</span>
    </Link>
  );
}

function Results({ q, kind }: { q: string; kind: Kind }) {
  const tracks = useSearchTracks(kind === 'tracks' ? q : '');
  const artists = useSearchArtists(kind === 'artists' ? q : '');
  const playlists = useSearchPlaylists(kind === 'playlists' ? q : '');
  if (kind === 'tracks') {
    return (
      <TrackQueryList query={tracks} label={t("Search: {v0}", { v0: q })} href={`/search?q=${encodeURIComponent(q)}`} empty={{ title: t("Nothing for “{v0}”", { v0: q }), body: t("Check the spelling, try fewer words, or look under Artists and Playlists.") }} />
    );
  }
  if (kind === 'artists') return <GridResults query={artists} render={(a) => <ArtistCard artist={a} />} empty={t("No artists matched “{v0}”.", { v0: q })} />;
  return <GridResults query={playlists} render={(p) => <PlaylistCard playlist={p} />} empty={t("No playlists matched “{v0}”.", { v0: q })} />;
}

export default function Search() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const q = (params.get('q') ?? '').trim().slice(0, 120);
  const rawKind = params.get('type');
  const kind: Kind = rawKind === 'artists' || rawKind === 'playlists' ? rawKind : 'tracks';
  const [draft, setDraft] = useState(q);
  const recent = useLibrary((s) => s.searches);
  const genres = useGenres();
  const charts = useCharts();
  const chartTracks = useMemo(() => flattenTracks(charts.data), [charts.data]);
  const trending = chartTracks.slice(0, 6);
  const playTrending = usePlayFrom(chartTracks, t('Charts'), '/charts');
  const top = trending[0];
  const aura = useArtworkAura(top?.artwork, top?.id ?? 'search');
  const heroImage = ownImage(top?.artwork.medium ?? top?.artwork.small);
  const artists = useMemo(() => {
    const seen = new Set<string>();
    return chartTracks.filter((track) => (seen.has(track.artist.id) ? false : (seen.add(track.artist.id), true))).slice(0, 6);
  }, [chartTracks]);
  usePageTitle(q ? `“${q}”` : t('Search'), {
    noindex: Boolean(q),
    description: q ? t('Search results for “{v0}” on Auralis.', { v0: q }) : t('Search every song, artist and playlist on Auralis.'),
    keywords: q ? [q, `${q} song`, `${q} music`] : ['search music', 'find songs', 'search artists', 'search playlists'],
  });

  useEffect(() => setDraft(q), [q]);

  // One place records a search, so one search is one record: whether it came from this
  // box, the overlay, a recent-search tap or a link. A refresh of the same results is not another search.
  useEffect(() => {
    if (!q) return;
    let last: string | null = null;
    try {
      last = sessionStorage.getItem('auralis.lastsearch');
    } catch {
      /* private mode */
    }
    if (last === q) return;
    try {
      sessionStorage.setItem('auralis.lastsearch', q);
    } catch {
      /* private mode */
    }
    useLibrary.getState().recordSearch(q);
  }, [q]);

  const go = (term: string, type: Kind = kind) => {
    const clean = term.trim();
    const search = new URLSearchParams();
    if (clean) search.set('q', clean);
    if (clean && type !== 'tracks') search.set('type', type);
    navigate({ pathname: '/search', search: search.toString() ? `?${search}` : '' }, { replace: Boolean(q) && Boolean(clean) });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    go(draft);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  return (
    <div>
      <PageHero
        eyebrow={t('Find your next favourite')}
        title={t('Search')}
        sub={q ? t('Results for “{v0}”. Narrow them down, or start a new search.', { v0: q }) : t('Every song, artist and playlist on Auralis — one box away.')}
        image={heroImage}
        aura={aura}
      />

      <form role="search" onSubmit={submit} className="sticky top-0 z-header -mt-px bg-bg/90 px-4 pb-3 pt-2 backdrop-blur">
        <div className="relative">
          <SearchIcon size={20} aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-2" />
          <input
            type="search"
            name="q"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={t("Search songs, artists and playlists")}
            placeholder={t("Songs, artists, playlists")}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            maxLength={120}
            className="h-12 w-full rounded-full bg-surface-2 pl-12 pr-12 text-[16px] placeholder:text-ink-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 [&::-webkit-search-cancel-button]:hidden"
          />
          {draft && (
            <button type="button" aria-label={t("Clear search")} onClick={() => { setDraft(''); go(''); }} className="absolute right-0 top-0 grid size-12 place-items-center text-ink-2 hover:text-ink-0">
              <X size={20} aria-hidden />
            </button>
          )}
        </div>
        {q && (
          <div className="mt-3 overflow-x-auto">
            <Segmented label={t("Result type")} options={KINDS} value={kind} onChange={(next) => go(q, next)} />
          </div>
        )}
      </form>

      {q ? (
        <Results q={q} kind={kind} />
      ) : (
        <div>
          {recent.length > 0 && (
            <section className="px-4 pb-2" aria-labelledby="recent-title">
              <div className="flex items-center justify-between">
                <h2 id="recent-title" className="text-[20px] font-bold tracking-tight">
                  {t("Recent searches")}</h2>
                <button type="button" onClick={() => useLibrary.getState().clearSearches()} className="min-h-11 rounded-full px-3 text-[13px] font-semibold text-ink-1 hover:text-ink-0">
                  {t("Clear")}</button>
              </div>
              <ul className="flex flex-wrap gap-2">
                {recent.slice(0, 8).map((term) => (
                  <li key={term}>
                    <button type="button" onClick={() => go(term, 'tracks')} className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full bg-surface-2 px-4 text-[14px] font-medium hover:bg-surface-3">
                      <Clock size={16} aria-hidden className="shrink-0 text-ink-2" />
                      <span className="truncate">{term}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {trending.length > 0 && (
            <section className="mt-5" aria-labelledby="trending-title">
              <div className="flex items-end justify-between gap-3 px-4">
                <div>
                  <h2 id="trending-title" className="text-[20px] font-bold tracking-tight">{t('Trending now')}</h2>
                  <p className="text-[13px] text-ink-2">{t('Straight from the chart. Play one, or dive into the artists.')}</p>
                </div>
                <Link to="/charts" className="inline-flex min-h-11 shrink-0 items-center gap-1 text-[13px] font-semibold text-accent-text">{t('See all')} <ArrowRight size={14} aria-hidden /></Link>
              </div>
              <div className="hscroll no-scrollbar mt-2 flex snap-x snap-mandatory gap-1 overflow-x-auto px-4 pb-1 scroll-pl-4">
                {trending.map((track, index) => (
                  <div key={track.id} className="w-[148px] shrink-0 snap-start sm:w-[168px] lg:w-[184px]">
                    <TrackCard track={track} onPlay={() => playTrending(index)} priority={index < 3} />
                  </div>
                ))}
              </div>
            </section>
          )}

          {artists.length > 0 && (
            <section className="mt-6 px-4" aria-labelledby="artists-title">
              <div className="mb-2 flex items-end justify-between gap-3">
                <div>
                  <h2 id="artists-title" className="text-[20px] font-bold tracking-tight">{t('Artists on repeat')}</h2>
                  <p className="text-[13px] text-ink-2">{t('The voices behind the chart right now.')}</p>
                </div>
              </div>
              <div className="hscroll no-scrollbar flex snap-x snap-mandatory gap-1 overflow-x-auto px-4 pb-1 scroll-pl-4">
                {artists.map((track) => (
                  <div key={track.artist.id} className="w-[132px] shrink-0 snap-start sm:w-[148px] lg:w-[160px]">
                    <ArtistRefCard artist={track.artist} />
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="mt-6 px-4" aria-labelledby="browse-title">
            <h2 id="browse-title" className="mb-1 text-[20px] font-bold tracking-tight">{t("Browse all")}</h2>
            <p className="mb-3 text-[13px] text-ink-2">{t('Every genre has its own colour, cover and queue.')}</p>
            {genres.isPending ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {Array.from({ length: 8 }, (_, i) => (
                  <Skeleton key={i} className="h-24" />
                ))}
              </div>
            ) : genres.isError ? (
              <ErrorState error={genres.error} onRetry={() => void genres.refetch()} compact />
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                <li>
                  <GenreTile genre={{ slug: 'charts', name: 'Charts', blurb: '' }} to="/charts" />
                </li>
                {genres.data!.map((genre) => (
                  <li key={genre.slug}>
                    <GenreTile genre={genre} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
