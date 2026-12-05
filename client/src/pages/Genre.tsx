import { t } from '../lib/i18n';
import { Link, useParams } from 'react-router';
import { ArrowRight, Clock3, Mic2, Play, Shuffle, Sparkles, Users } from 'lucide-react';
import { useMemo } from 'react';
import { flattenTracks, useGenres, useGenreTracks } from '../data/queries';
import { genreAura, genreColors } from '../ui/Cards';
import { DetailBar } from '../ui/DetailBar';
import { useGenreMetadata } from '../lib/seo';
import { PullToRefresh } from '../ui/PullToRefresh';
import { TrackQueryList, usePlayFrom } from '../ui/TrackList';
import { buttonClasses } from '../ui/Button';
import { ArtworkMosaic } from '../ui/ArtworkMosaic';
import { Aura } from '../ui/Aura';
import { usePlayer } from '../stores/player';

export default function Genre() {
  const { id = '' } = useParams();
  const slug = id.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const genres = useGenres();
  const info = genres.data?.find((g) => g.slug === slug);
  const name = info?.name ? t(info.name) : slug.replace(/-/g, ' ');
  const tracks = useGenreTracks(slug);
  const all = useMemo(() => flattenTracks(tracks.data), [tracks.data]);
  const topTrack = all[0];
  const [from, to] = genreColors(slug);
  const aura = genreAura(slug);
  useGenreMetadata(name, slug, info?.blurb ?? '', topTrack);

  const playAll = usePlayFrom(all, name, `/genre/${slug}`);
  const shuffle = () => {
    const player = usePlayer.getState();
    if (all.length === 0) return;
    const start = Math.floor(Math.random() * all.length);
    player.playQueue([...all], start, { label: name, href: `/genre/${slug}` });
  };

  const artists = new Set(all.map((track) => track.artist.id)).size;
  const minutes = Math.round(all.reduce((sum, track) => sum + track.duration_ms, 0) / 60000);

  return (
    <div>
      <PullToRefresh onRefresh={() => tracks.refetch()} />
      <div className="relative overflow-hidden" style={{ backgroundImage: `linear-gradient(180deg, ${from}, ${to} 62%, transparent)` }}>
        <Aura color={aura} intensity={0.7} seed={slug} />
        <div className="relative">
          <DetailBar title={name} fallback="/genres" />
          <header className="px-4 pb-6 pt-2 text-white">
            <div className="flex items-end gap-4">
              <ArtworkMosaic tracks={all} count={6} tilt={-7} className="w-28 shrink-0 sm:w-36" />
              <div className="min-w-0 pb-0.5">
                <p className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.18em] text-white/75">
                  <Sparkles size={12} aria-hidden /> {t('Genre')}
                </p>
                <h1 className="mt-1 text-[32px] font-bold capitalize leading-[1.02] tracking-[-0.03em] sm:text-[44px]">{name}</h1>
                {info?.blurb && <p className="mt-1.5 line-clamp-2 text-[13.5px] leading-snug text-white/85 sm:text-[14.5px]">{t(info.blurb)}</p>}
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-medium text-white/75">
                  <span className="inline-flex items-center gap-1"><Mic2 size={12} aria-hidden /> {all.length > 0 ? t('{v0} songs', { v0: all.length }) : t('Fresh picks')}</span>
                  {artists > 0 && <span className="inline-flex items-center gap-1"><Users size={12} aria-hidden /> {artists === 1 ? t('{v0} artist', { v0: artists }) : t('{v0} artists', { v0: artists })}</span>}
                  {minutes > 0 && <span className="inline-flex items-center gap-1"><Clock3 size={12} aria-hidden /> {t('{v0} min', { v0: minutes })}</span>}
                </div>
              </div>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => playAll(0)} disabled={all.length === 0} className={buttonClasses({ variant: 'primary', className: 'h-11 px-5 shadow-2' })}>
                <Play size={17} fill="currentColor" aria-hidden /> {t('Play all')}
              </button>
              <button type="button" onClick={shuffle} disabled={all.length < 2} className={buttonClasses({ variant: 'secondary', className: 'h-11 border-white/20 bg-white/10 px-4 text-white hover:bg-white/15' })}>
                <Shuffle size={16} aria-hidden /> {t('Shuffle')}
              </button>
              <Link to="/genres" className="ml-auto inline-flex min-h-11 items-center gap-1 text-[13px] font-semibold text-white/80 hover:text-white">
                {t('All genres')} <ArrowRight size={14} aria-hidden />
              </Link>
            </div>
          </header>
        </div>
      </div>

      <div className="relative -mt-2">
        <TrackQueryList
          query={tracks}
          label={name}
          href={`/genre/${slug}`}
          empty={{
            title: t('Nothing in {v0} yet', { v0: name }),
            body: t('Try another genre.'),
            action: <Link to="/genres" className={buttonClasses({ variant: 'secondary' })}>{t('Browse genres')}</Link>,
          }}
          footer={
            genres.data && genres.data.length > 1 ? (
              <div className="px-4 py-6">
                <h2 className="mb-2 text-[15px] font-bold tracking-tight">{t('Keep exploring')}</h2>
                <div className="flex flex-wrap gap-2">
                  {genres.data.filter((genre) => genre.slug !== slug).slice(0, 6).map((genre) => (
                    <Link key={genre.slug} to={`/genre/${genre.slug}`} className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface-1 px-4 text-[13px] font-semibold capitalize text-ink-1 transition-colors hover:bg-surface-2">
                      {t(genre.name)}
                    </Link>
                  ))}
                </div>
              </div>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}
