import { t, useLocale } from '../lib/i18n';
import { ArrowUpRight, Disc3, Drum, Flame, Guitar, Music2, Piano, Radio, Sparkles, Star, Waves, Zap, type LucideIcon } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { flattenTracks, useCharts, useGenres } from '../data/queries';
import { useGenresMetadata } from '../lib/seo';
import { ArtworkMosaic } from '../ui/ArtworkMosaic';
import { Aura } from '../ui/Aura';
import { buttonClasses } from '../ui/Button';
import { genreAura, genreColors } from '../ui/Cards';
import { PageHero, usePageTitle } from '../ui/Page';
import { PullToRefresh } from '../ui/PullToRefresh';
import { Tilt } from '../ui/reactbits';
import { EmptyState, ErrorState } from '../ui/States';
import { CardSkeleton } from '../ui/TrackCard';
import { Badge } from '../ui/shadcn/badge';

function iconFor(slug: string): LucideIcon {
  if (/hip|rap|trap/.test(slug)) return MicIcon;
  if (/rock|metal|punk|indie/.test(slug)) return Guitar;
  if (/electro|house|techno|edm|dance/.test(slug)) return Zap;
  if (/jazz|blues|soul/.test(slug)) return Piano;
  if (/classic|orchestra|piano/.test(slug)) return Music2;
  if (/uzbek|folk|traditional|shashmaqom/.test(slug)) return Waves;
  if (/pop/.test(slug)) return Star;
  if (/r&b|rnb|love/.test(slug)) return Disc3;
  if (/drum|bass|dnb/.test(slug)) return Drum;
  if (/ambient|chill|lofi|lo-fi/.test(slug)) return Radio;
  return Sparkles;
}
const MicIcon: LucideIcon = Radio;

export default function Genres() {
  usePageTitle(t('Genres'), { description: t('Every sound on Auralis, one page'), path: '/genres' });
  useGenresMetadata();
  const genres = useGenres();
  const charts = useCharts();
  const locale = useLocale();
  const chartTracks = useMemo(() => flattenTracks(charts.data), [charts.data]);
  const list = genres.data ?? [];
  // Tracks name their genre ("Hip-hop"), pages address it by slug ("hiphop").
  const slugByName = useMemo(() => new Map(list.map((genre) => [genre.name.toLowerCase().replace(/[^a-z0-9]/g, ''), genre.slug])), [list]);

  const { covers, counts } = useMemo(() => {
    const covers = new Map<string, (typeof chartTracks)[number]>();
    const counts = new Map<string, number>();
    for (const track of chartTracks) {
      if (!track.genre) continue;
      const slug = slugByName.get(track.genre.toLowerCase().replace(/[^a-z0-9]/g, '')) ?? track.genre;
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
      if (!covers.has(slug)) covers.set(slug, track);
    }
    return { covers, counts };
  }, [chartTracks, slugByName]);
  const totalTracks = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const topGenre = [...list].filter((genre) => covers.has(genre.slug)).sort((a, b) => (counts.get(b.slug) ?? 0) - (counts.get(a.slug) ?? 0))[0]?.name ?? list[0]?.name ?? '—';

  return (
    <div>
      <PullToRefresh onRefresh={() => Promise.all([genres.refetch(), charts.refetch()])} />
      <PageHero
        eyebrow={t('Explore the map')}
        title={t('Genres')}
        sub={t('Every sound on Auralis, gathered into worlds. Pick a door and let the queue surprise you.')}
        aura="99 140 255"
        actions={
          <Link to="/charts" className={buttonClasses({ variant: 'secondary', className: 'h-11 px-4' })}>
            <Flame size={17} aria-hidden /> {t('The chart')}
          </Link>
        }
        stats={[
          { label: t('Genres'), value: list.length, hint: t('to explore') },
          { label: t('Charted'), value: totalTracks, hint: t('songs on rotation') },
          { label: t('Your interests'), value: locale.interests.length, hint: locale.interests.length ? t('shaping your picks') : t('tap to add some') },
          { label: t('Top genre'), value: topGenre, hint: t('right now') },
        ]}
      >
        <div className="mt-5 flex items-center gap-4">
          <ArtworkMosaic tracks={chartTracks} count={6} className="w-28 shrink-0 sm:w-36" />
          <div className="min-w-0">
            <p className="text-[15px] font-semibold leading-snug">{t('Not sure where to start?')}</p>
            <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{t('Follow the chart, or tell us what you like and your Home page will learn the rest.')}</p>
            <Link to="/profile" className="mt-2 inline-flex min-h-11 items-center gap-1 text-[13px] font-semibold text-accent-text">
              {t('Set your interests')} <ArrowUpRight size={14} aria-hidden />
            </Link>
          </div>
        </div>
      </PageHero>

      <section className="px-4 pb-8 pt-5" aria-labelledby="all-genres">
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 id="all-genres" className="text-[23px] font-bold tracking-tight">{t('All genres')}</h2>
            <p className="text-[13px] text-ink-2">{list.length > 0 ? t('{v0} worlds, each with its own colour.', { v0: list.length }) : t('Loading the map…')}</p>
          </div>
          <Badge variant="accent" className="hidden gap-1 sm:inline-flex">
            <Sparkles size={12} aria-hidden /> {t('Curated')}
          </Badge>
        </div>

        {genres.isPending ? (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-6">{Array.from({ length: 8 }, (_, i) => <CardSkeleton key={i} className="aspect-[4/5] sm:aspect-square" />)}</div>
        ) : genres.isError ? (
          <ErrorState error={genres.error} onRetry={() => void genres.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState title={t('No genres yet')} body={t('The catalogue is empty for now. Check back soon.')} />
        ) : (
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {list.map((genre, index) => {
              const [from, to] = genreColors(genre.slug);
              const track = covers.get(genre.slug);
              const count = counts.get(genre.slug) ?? 0;
              const Icon = iconFor(genre.slug);
              return (
                <li key={genre.slug} className="min-w-0">
                  <Tilt max={4}>
                    <Link
                      to={`/genre/${genre.slug}`}
                      data-genre={genre.slug}
                      className="group relative flex aspect-[4/5] flex-col justify-end overflow-hidden rounded-2xl border border-white/10 bg-surface-2 p-3 shadow-2 transition-shadow hover:shadow-2 sm:aspect-square"
                      style={{ backgroundImage: `linear-gradient(160deg, ${from}, ${to})` }}
                    >
                      <Aura color={genreAura(genre.slug)} intensity={0.6} seed={genre.slug} />
                      {track && (
                        <img
                          src={track.artwork.medium ?? track.artwork.small ?? undefined}
                          alt=""
                          loading={index < 4 ? 'eager' : 'lazy'}
                          aria-hidden
                          className="absolute -right-5 -top-5 size-[74%] rotate-[8deg] rounded-xl object-cover opacity-75 shadow-2 ring-1 ring-white/25 transition-transform duration-500 group-hover:rotate-0 group-hover:scale-105"
                        />
                      )}
                      <span aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent" />
                      {!track && (
                        <span aria-hidden className="absolute -right-6 top-2 grid size-28 place-items-center rounded-full border border-white/20 opacity-30">
                          <span className="grid size-16 place-items-center rounded-full border border-white/30">
                            <Icon size={28} />
                          </span>
                        </span>
                      )}
                      <span className="relative mb-auto inline-flex size-9 items-center justify-center rounded-full border border-white/25 bg-white/10 text-white backdrop-blur-sm">
                        <Icon size={17} aria-hidden />
                      </span>
                      <span className="relative min-w-0 text-white">
                        <span className="flex items-end justify-between gap-2">
                          <span className="text-[17px] font-bold capitalize leading-tight tracking-tight drop-shadow-sm sm:text-[18px]">{t(genre.name)}</span>
                          <ArrowUpRight size={16} aria-hidden className="mb-0.5 shrink-0 opacity-60 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                        </span>
                        <span className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-white/70">{genre.blurb ? t(genre.blurb) : t('Open this world')}</span>
                        {count > 0 && <span className="mt-1.5 inline-flex rounded-full bg-black/30 px-2 py-0.5 text-[10.5px] font-semibold text-white/85 backdrop-blur">{t('{v0} charting', { v0: count })}</span>}
                      </span>
                    </Link>
                  </Tilt>
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-1 p-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 place-items-center rounded-full bg-accent/15 text-accent-text" aria-hidden><Sparkles size={19} /></span>
            <p className="min-w-0 text-[13px] leading-snug text-ink-1">{t('Every genre page starts with its biggest song and keeps going from there.')}</p>
          </div>
          <Link to="/search" className={buttonClasses({ variant: 'ghost', className: 'h-11 px-3' })}>{t('Search instead')}</Link>
        </div>
      </section>
    </div>
  );
}
