import { t } from '../lib/i18n';
import { BadgeCheck } from 'lucide-react';
import { useMemo } from 'react';
import { useParams } from 'react-router';
import { flattenTracks, useArtist, useArtistTracks } from '../data/queries';
import { formatCount } from '../lib/format';
import { artistPath, idFromParam } from '../lib/nav';
import { Artwork } from '../ui/Artwork';
import { DetailBar } from '../ui/DetailBar';
import { usePageTitle } from '../ui/Page';
import { PlayControls } from '../ui/PlayControls';
import { PullToRefresh } from '../ui/PullToRefresh';
import { ErrorState } from '../ui/States';
import { Skeleton } from '../ui/Spinner';
import { TrackList, TrackQueryList } from '../ui/TrackList';

export default function ArtistPage() {
  const id = idFromParam(useParams().id);
  const artistQuery = useArtist(id);
  const tracksQuery = useArtistTracks(id);
  const artist = artistQuery.data;
  const tracks = useMemo(() => flattenTracks(tracksQuery.data), [tracksQuery.data]);
  const popular = useMemo(() => [...tracks].sort((a, b) => b.playback_count - a.playback_count).slice(0, 5), [tracks]);
  usePageTitle(artist?.username ?? t("Artist"));

  if (artistQuery.isError && !artist) {
    return (
      <div>
        <DetailBar title={t("Artist")} />
        <ErrorState error={artistQuery.error} onRetry={() => void artistQuery.refetch()} />
      </div>
    );
  }
  if (!artist) {
    return (
      <div aria-busy>
        <DetailBar title="" />
        <div className="flex items-center gap-4 px-4 pt-4">
          <Skeleton className="size-28 rounded-full" />
          <Skeleton className="h-8 w-40 rounded" />
        </div>
      </div>
    );
  }

  const label = t("Tracks: {artist}", { artist: artist.username });
  const bio = artist.bio.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const where = [artist.city, artist.country_code].filter(Boolean).join(', ');
  return (
    <div>
      <PullToRefresh onRefresh={() => Promise.all([artistQuery.refetch(), tracksQuery.refetch()])} />
      <div className="bg-gradient-to-b from-surface-3 to-transparent">
        <DetailBar title={artist.username} />
        <header className="flex flex-col items-center gap-4 px-4 pb-4 pt-2 text-center sm:flex-row sm:text-left md:px-6">
          <Artwork art={{ small: artist.avatar_url, medium: artist.avatar_url, large: artist.avatar_url }} seed={`artist-${artist.id}`} round priority alt={`${artist.username}`} sizes="160px" className="size-36 shrink-0 shadow-3 sm:size-40" />
          <div className="min-w-0">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">{t("Artist")}</p>
            <h1 className="mt-1 flex items-center justify-center gap-2 text-[30px] font-bold leading-tight tracking-tight sm:justify-start md:text-[42px]">
              <span className="truncate">{artist.username}</span>
              {artist.verified && <BadgeCheck size={26} className="shrink-0 text-accent-text" aria-label={t("Verified")} />}
            </h1>
            <p className="text-[14px] text-ink-1">
              {[artist.followers_count > 0 && t("{count} followers", { count: formatCount(artist.followers_count) }), artist.track_count > 0 && t("{count} tracks", { count: formatCount(artist.track_count) }), where].filter(Boolean).join(' · ')}
            </p>
          </div>
        </header>
      </div>

      <div className="px-4 pb-2 pt-1 md:px-6">
        <PlayControls tracks={tracks} label={label} href={artistPath(artist)} />
      </div>

      {popular.length > 1 && (
        <section className="mt-5" aria-labelledby="popular-title">
          <h2 id="popular-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight md:px-6">
            {t("Popular")}</h2>
          <TrackList tracks={popular} label={t("Popular: {artist}", { artist: artist.username })} href={artistPath(artist)} ranked />
        </section>
      )}

      <section className="mt-6" aria-labelledby="all-title">
        <h2 id="all-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight md:px-6">
          {t("All tracks")}</h2>
        <TrackQueryList query={tracksQuery} label={label} href={artistPath(artist)} empty={{ title: t("No tracks yet"), body: t("This artist has nothing we can play right now.") }} />
      </section>

      {bio.length > 40 && (
        <section className="px-4 pb-4 pt-6 md:px-6" aria-labelledby="about-title">
          <h2 id="about-title" className="pb-1 text-[20px] font-bold tracking-tight">
            {t("About")}</h2>
          <p className="selectable max-w-prose text-[14.5px] leading-relaxed text-ink-1 [overflow-wrap:anywhere]">{bio.slice(0, 900)}</p>
        </section>
      )}
    </div>
  );
}
