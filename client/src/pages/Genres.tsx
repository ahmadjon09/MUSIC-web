import { t } from '../lib/i18n';
import { useGenres } from '../data/queries';
import { GenreTile } from '../ui/Cards';
import { PageHeader } from '../ui/Page';
import { useGenresMetadata } from '../lib/seo';
import { ErrorState } from '../ui/States';
import { Skeleton } from '../ui/Spinner';

export default function Genres() {
  useGenresMetadata();
  const genres = useGenres();
  return (
    <div>
      <PageHeader title={t("Genres")} sub={t("Pick a sound and keep going")} />
      <div className="px-4">
        {genres.isPending ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 12 }, (_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        ) : genres.isError ? (
          <ErrorState error={genres.error} onRetry={() => void genres.refetch()} />
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {genres.data.map((genre) => (
              <li key={genre.slug}>
                <GenreTile genre={genre} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
