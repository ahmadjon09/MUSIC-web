import { t } from '../lib/i18n';
import { BadgeCheck, MapPin, Mic2, Play, Users } from 'lucide-react';
import { useMemo } from 'react';
import { useParams } from 'react-router';
import { flattenTracks, useArtist, useArtistTracks } from '../data/queries';
import { formatCount } from '../lib/format';
import { artistPath, idFromParam } from '../lib/nav';
import { Artwork } from '../ui/Artwork';
import { ArtworkMosaic } from '../ui/ArtworkMosaic';
import { Aura } from '../ui/Aura';
import { useArtworkAura } from '../ui/aura';
import { ownImage } from '../lib/sanitize';
import { DetailBar } from '../ui/DetailBar';
import { useArtistMetadata } from '../lib/seo';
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
  const aura = useArtworkAura(tracks[0]?.artwork, artist?.id ?? id);
  const banner = ownImage(artist?.banner_url) ?? ownImage(tracks[0]?.artwork.large ?? tracks[0]?.artwork.medium);
  useArtistMetadata(artist);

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
      <div className="relative isolate overflow-hidden border-b border-line">
        {banner && <img src={banner} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-125 object-cover opacity-40 blur-3xl" />}
        <Aura color={aura} intensity={0.75} seed={artist.id} />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-bg/50 to-bg" />
        <div className="relative">
          <DetailBar title={artist.username} />
          <header className="flex flex-col items-center gap-5 px-4 pb-5 pt-2 text-center sm:flex-row sm:items-end sm:text-left md:px-6">
            <div className="relative shrink-0">
              <span aria-hidden className="absolute -inset-3 rounded-full bg-accent/20 blur-2xl" />
              <Artwork art={{ small: artist.avatar_url, medium: artist.avatar_url, large: artist.avatar_url }} seed={`artist-${artist.id}`} round priority alt={`${artist.username}`} sizes="176px" className="relative size-32 shadow-3 ring-4 ring-white/10 sm:size-40" />
            </div>
            <div className="min-w-0">
              <p className="flex items-center justify-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.18em] text-accent-text sm:justify-start">
                <Mic2 size={12} aria-hidden /> {t("Artist")}
              </p>
              <h1 className="mt-1 flex items-center justify-center gap-2 text-[34px] font-bold leading-[1.02] tracking-[-0.03em] sm:justify-start md:text-[48px]">
                <span className="truncate">{artist.username}</span>
                {artist.verified && <BadgeCheck size={26} className="shrink-0 text-accent-text" aria-label={t("Verified")} />}
              </h1>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12.5px] font-medium text-ink-1 sm:justify-start">
                {artist.followers_count > 0 && <span className="inline-flex items-center gap-1"><Users size={13} aria-hidden /> {t("{count} followers", { count: formatCount(artist.followers_count) })}</span>}
                {artist.track_count > 0 && <span className="inline-flex items-center gap-1"><Play size={12} aria-hidden /> {t("{count} tracks", { count: formatCount(artist.track_count) })}</span>}
                {where && <span className="inline-flex items-center gap-1"><MapPin size={13} aria-hidden /> {where}</span>}
              </div>
            </div>
          </header>
          <div className="px-4 pb-5 md:px-6">
            <PlayControls tracks={tracks} label={label} href={artistPath(artist)} />
          </div>
        </div>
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
        <section className="px-4 pb-6 pt-6 md:px-6" aria-labelledby="about-title">
          <div className="flex items-start gap-4 rounded-2xl border border-line bg-surface-1 p-4">
            {tracks.length > 2 && <ArtworkMosaic tracks={tracks} count={4} className="hidden w-24 shrink-0 sm:block" tilt={-7} />}
            <div className="min-w-0">
              <h2 id="about-title" className="text-[20px] font-bold tracking-tight">{t("About")}</h2>
              <p className="selectable mt-1 max-w-prose text-[14px] leading-relaxed text-ink-1 [overflow-wrap:anywhere]">{bio.slice(0, 900)}</p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
