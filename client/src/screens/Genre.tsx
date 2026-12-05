import { t } from '../lib/i18n';
import { useParams } from 'react-router';
import { flattenTracks, useGenres, useGenreTracks } from '../data/queries';
import { genreColors } from '../ui/Cards';
import { DetailBar } from '../ui/DetailBar';
import { useGenreMetadata } from '../lib/seo';
import { PullToRefresh } from '../ui/PullToRefresh';
import { TrackQueryList } from '../ui/TrackList';
import { Link } from 'react-router';
import { buttonClasses } from '../ui/Button';

export default function Genre() {
  const { id = '' } = useParams();
  const slug = id.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const genres = useGenres();
  const info = genres.data?.find((g) => g.slug === slug);
  const name = info?.name ? t(info.name) : slug.replace(/-/g, ' ');
  const tracks = useGenreTracks(slug);
  const topTrack = flattenTracks(tracks.data)[0];
  const [from, to] = genreColors(slug);
  useGenreMetadata(name, slug, info?.blurb ?? '', topTrack);
  return (
    <div>
      <PullToRefresh onRefresh={() => tracks.refetch()} />
      <div className="-mb-14" style={{ backgroundImage: `linear-gradient(180deg, ${from}, ${to} 60%, transparent)` }}>
        <DetailBar title={name} fallback="/genres" />
        <header className="px-4 pb-8 pt-4 text-white">
          <p className="text-[12px] font-semibold uppercase tracking-[0.14em] opacity-80">{t("Genre")}</p>
          <h1 className="mt-1 text-[34px] font-bold capitalize leading-tight tracking-tight">{name}</h1>
          {info?.blurb && <p className="mt-1.5 max-w-prose text-[15px] leading-relaxed opacity-90">{t(info.blurb)}</p>}
        </header>
      </div>
      <div className="relative">
        <TrackQueryList
          query={tracks}
          label={name}
          href={`/genre/${slug}`}
          empty={{ title: t("Nothing in {v0} yet", { v0: name }), body: t("Try another genre."), action: <Link to="/genres" className={buttonClasses({ variant: 'secondary' })}>{t("Browse genres")}</Link> }}
        />
      </div>
    </div>
  );
}
