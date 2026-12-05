import { useTrackMetadata } from '../lib/seo';
import { t } from '../lib/i18n';
import { ListPlus, Mic2, Share2 } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useParams } from 'react-router';
import { flattenTracks, useRelated, useTrack } from '../data/queries';
import { generateArtworkDataUrl } from '../lib/artwork';
import { formatCount, formatDuration } from '../lib/format';
import { genreSlugFor } from '../lib/genre';
import { artistPath, idFromParam, trackPath } from '../lib/nav';
import { ownImage } from '../lib/sanitize';
import { useModals } from '../modals/useModals';
import { usePlayer } from '../stores/player';
import { Aura } from '../ui/Aura';
import { Artwork } from '../ui/Artwork';
import { useArtworkAura } from '../ui/aura';
import { Button, IconButton } from '../ui/Button';
import { DetailBar } from '../ui/DetailBar';
import { LikeButton } from '../ui/LikeButton';
import { PullToRefresh } from '../ui/PullToRefresh';
import { ErrorState } from '../ui/States';
import { Skeleton } from '../ui/Spinner';
import { TrackQueryList } from '../ui/TrackList';
import { Equalizer } from '../ui/TrackRow';
import { Ellipsis, Pause, Play } from 'lucide-react';

export default function TrackPage() {
  const id = idFromParam(useParams().id);
  const trackQuery = useTrack(id);
  const track = trackQuery.data;
  useTrackMetadata(track);
  const related = useRelated(id);
  const { open } = useModals();
  const isCurrent = usePlayer((s) => s.queue[s.index]?.id === id);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const relatedTracks = useMemo(() => flattenTracks(related.data), [related.data]);
  const aura = useArtworkAura(track?.artwork, id ?? '');

  if (trackQuery.isError && !track) {
    return (
      <div>
        <DetailBar title={t("Track")} />
        <ErrorState error={trackQuery.error} onRetry={() => void trackQuery.refetch()} />
      </div>
    );
  }
  if (!track) {
    return (
      <div aria-busy>
        <DetailBar title="" />
        <div className="px-4 pt-2">
          <Skeleton className="mx-auto aspect-square w-full max-w-[280px]" />
          <Skeleton className="mt-5 h-8 w-3/4 rounded" />
          <Skeleton className="mt-3 h-4 w-1/2 rounded" />
        </div>
      </div>
    );
  }

  const genreSlug = genreSlugFor(track.genre);
  const backdrop = ownImage(track.artwork.small) ?? ownImage(track.artwork.medium) ?? generateArtworkDataUrl(track.id);
  const facts: [string, string][] = [[t("Length"), formatDuration(track.duration_ms)]];
  if (track.album) facts.push([t("Album"), track.album]);
  if (track.genre) facts.push([t("Genre"), track.genre]);
  if (track.playback_count > 0) facts.push([t("Plays"), formatCount(track.playback_count)]);
  if (track.likes_count > 0) facts.push([t("Likes"), formatCount(track.likes_count)]);

  const play = () => {
    const player = usePlayer.getState();
    if (isCurrent) return player.toggle();
    // What plays is what the page shows: this track, then the related list as far as it has loaded.
    player.playQueue([track, ...relatedTracks.filter((t) => t.id !== track.id)], 0, { label: t("More like {v0}", { v0: track.title }), href: trackPath(track) });
  };

  return (
    <div>
      <PullToRefresh onRefresh={() => Promise.all([trackQuery.refetch(), related.refetch()])} />
      <div className="relative overflow-hidden">
        <img src={backdrop} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-150 object-cover opacity-40 blur-3xl" />
        <Aura color={aura} seed={track.id} intensity={0.55} />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-bg/50 to-bg" />
        <div aria-hidden className="pointer-events-none absolute inset-0 hero-atmosphere opacity-70" />
        <div className="relative">
          <DetailBar title={track.title} />
          <div className="px-4 pb-2 pt-1 md:flex md:items-end md:gap-6 md:px-6">
            <div className="relative mx-auto w-full max-w-[280px] shrink-0 md:mx-0 md:max-w-[248px]">
              <div aria-hidden className="absolute -inset-3 rounded-[28px] bg-accent/15 blur-2xl" />
              <span
                aria-hidden
                className="vinyl left-[17%] top-[-3%] w-[88%]"
                data-spinning={isCurrent && isPlaying ? 'true' : 'false'}
                style={{ animationDelay: '-7s' }}
              />
              <Artwork art={track.artwork} seed={track.id} priority alt={t("Cover: {title}", { title: track.title })} sizes="(min-width: 768px) 248px, 280px" className="relative z-10 w-full rounded-2xl shadow-3 ring-1 ring-white/10" />
            </div>
            <div className="mt-5 min-w-0 md:mt-0">
              <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-1">
                {t("Song")}
                {isCurrent && isPlaying && <Equalizer playing tone="accent" />}
              </p>
              <h1 className="mt-1 text-[28px] font-bold leading-tight tracking-tight md:text-[40px]">{track.title}</h1>
              <Link to={artistPath(track.artist)} className="mt-1 inline-flex min-h-11 items-center gap-2 text-[16px] font-semibold hover:underline">
                <Artwork art={{ small: track.artist.avatar_url, medium: track.artist.avatar_url }} seed={`artist-${track.artist.id}`} round sizes="28px" className="size-7" />
                {track.artist.username}
              </Link>
              <p className="text-[13.5px] text-ink-1">
                {formatDuration(track.duration_ms)}
                {track.playback_count > 0 && ` · ${t("{count} plays", { count: formatCount(track.playback_count) })}`}
                {genreSlug && (
                  <>
                    {' · '}
                    <Link to={`/genre/${genreSlug}`} className="font-semibold underline-offset-2 hover:underline">
                      {track.genre}
                    </Link>
                  </>
                )}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="px-4 pb-1 pt-3 md:px-6">
        <div className="flex items-center gap-2">
          <Button variant="primary" disabled={!track.playable} onClick={play} className="h-12 flex-1 px-6 sm:flex-none" icon={isCurrent && isPlaying ? <Pause size={20} fill="currentColor" aria-hidden /> : <Play size={20} fill="currentColor" aria-hidden />}>
            {isCurrent && isPlaying ? t("Pause") : isCurrent ? t("Resume") : t("Play")}
          </Button>
          <LikeButton track={track} size={26} />
          <IconButton label={t("More options")} onClick={() => open('track', track.id)} tone="solid">
            <Ellipsis size={24} aria-hidden />
          </IconButton>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => open('add', track.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-[12.5px] font-semibold text-ink-1 transition-colors hover:bg-surface-3 hover:text-ink-0">
            <ListPlus size={16} aria-hidden /> {t('Add to playlist')}
          </button>
          {isCurrent && (
            <button type="button" onClick={() => open('lyrics')} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-[12.5px] font-semibold text-ink-1 transition-colors hover:bg-surface-3 hover:text-ink-0">
              <Mic2 size={16} aria-hidden /> {t('Lyrics')}
            </button>
          )}
          <button type="button" onClick={() => open('share', track.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-[12.5px] font-semibold text-ink-1 transition-colors hover:bg-surface-3 hover:text-ink-0">
            <Share2 size={16} aria-hidden /> {t('Share')}
          </button>
        </div>
      </div>

      {(track.description.trim() || track.tags.length > 0) && (
        <section className="px-4 pt-4 md:px-6">
          {track.description.trim() && <p className="selectable max-w-prose whitespace-pre-line text-[14.5px] leading-relaxed text-ink-1 [overflow-wrap:anywhere]">{track.description.trim().slice(0, 1000)}</p>}
          {track.tags.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-2">
              {track.tags.slice(0, 8).map((tag) => (
                <li key={tag}>
                  <Link to={`/search?q=${encodeURIComponent(tag)}`} className="inline-flex min-h-11 items-center rounded-full bg-surface-2 px-4 text-[13px] font-medium hover:bg-surface-3">
                    #{tag}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <dl className="mx-4 mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 md:mx-6">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-xl border border-line bg-surface-1 px-3.5 py-2.5">
            <dt className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-2">{label}</dt>
            <dd className="truncate text-[14px] font-medium">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-8" aria-labelledby="related-title">
        <h2 id="related-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight md:px-6">
          {t("More like this")}</h2>
        <p className="px-4 pb-2 text-[13px] text-ink-2 md:px-6">{t("It keeps going: scroll and more music like this loads.")}</p>
        <TrackQueryList
          query={related}
          label={t("More like {v0}", { v0: track.title })}
          href={trackPath(track)}
          empty={{ title: t("No similar tracks yet"), body: t("We could not find music like this right now.") }}
          footer={<p className="px-4 py-6 text-center text-[13px] text-ink-2">{t("You've reached the end of what we found.")}</p>}
        />
      </section>
    </div>
  );
}
