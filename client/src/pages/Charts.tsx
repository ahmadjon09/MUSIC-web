import { t } from '../lib/i18n';
import { Crown, Flame, Play, Sparkles, TrendingUp } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { flattenTracks, useCharts } from '../data/queries';
import { formatCount } from '../lib/format';
import { ownImage } from '../lib/sanitize';
import { useChartsMetadata } from '../lib/seo';
import { Artwork } from '../ui/Artwork';
import { useArtworkAura } from '../ui/aura';
import { buttonClasses } from '../ui/Button';
import { PageHero, usePageTitle } from '../ui/Page';
import { PullToRefresh } from '../ui/PullToRefresh';
import { Equalizer } from '../ui/TrackRow';
import { TrackQueryList, usePlayFrom } from '../ui/TrackList';
import { usePlayer } from '../stores/player';
import { Badge } from '../ui/shadcn/badge';
import type { Track } from '../lib/types';

function PodiumCard({ track, rank, onPlay }: { track: Track; rank: number; onPlay: () => void }) {
  const isCurrent = usePlayer((s) => s.queue[s.index]?.id === track.id);
  const playing = usePlayer((s) => s.isPlaying) && isCurrent;
  return (
    <button
      type="button"
      onClick={onPlay}
      className={`group relative flex w-[164px] shrink-0 snap-start flex-col overflow-hidden rounded-2xl border p-2.5 text-left transition-transform duration-200 active:scale-[0.98] sm:w-[200px] lg:w-auto lg:min-w-0 lg:max-w-[264px] lg:flex-1 ${
        rank === 1 ? 'border-accent/40 bg-accent/5 shadow-[0_24px_60px_-38px_var(--c-accent)]' : 'border-line bg-surface-1'
      }`}
    >
      <span className="relative block overflow-hidden rounded-xl shadow-2">
        <Artwork art={track.artwork} seed={track.id} priority sizes="(min-width: 1024px) 220px, 180px" className="w-full" />
        <span aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent" />
        <span
          aria-hidden
          className={`absolute left-2 top-2 grid size-9 place-items-center rounded-full text-[13px] font-black ${
            rank === 1 ? 'bg-accent text-accent-ink' : 'bg-black/60 text-white backdrop-blur'
          }`}
        >
          {rank === 1 ? <Crown size={17} /> : rank}
        </span>
        <span aria-hidden className="absolute bottom-2 right-2 grid size-10 place-items-center rounded-full bg-accent text-accent-ink shadow-2 transition-all sm:translate-y-1 sm:opacity-0 sm:group-hover:translate-y-0 sm:group-hover:opacity-100">
          {playing ? <Equalizer playing /> : <Play size={17} fill="currentColor" className="ml-0.5" />}
        </span>
      </span>
      <span className="mt-2 block min-w-0">
        <span className="line-clamp-1 text-[14px] font-bold leading-snug lg:text-[15.5px]">{track.title}</span>
        <span className="mt-0.5 flex items-center justify-between gap-2 text-[11.5px] text-ink-2">
          <span className="truncate">{track.artist.username}</span>
          <span className="shrink-0 tabular-nums">{formatCount(track.playback_count)}</span>
        </span>
      </span>
      <span className="sr-only">{t('{action} {title} by {artist}', { action: playing ? t('Pause') : t('Play'), title: track.title, artist: track.artist.username })}</span>
    </button>
  );
}

export default function Charts() {
  usePageTitle(t('Charts'), { description: t('What everyone is playing right now'), path: '/charts' });
  useChartsMetadata();
  const query = useCharts();
  const all = useMemo(() => flattenTracks(query.data), [query.data]);
  const top = all.slice(0, 3);
  const playAll = usePlayFrom(all, t('Charts'), '/charts');
  const heroImage = ownImage(top[0]?.artwork.medium ?? top[0]?.artwork.small);
  const aura = useArtworkAura(top[0]?.artwork, top[0]?.id ?? 'charts');
  const total = all.length;
  const genres = [...new Set(all.map((track) => track.genre).filter((genre): genre is string => Boolean(genre)))].slice(0, 2);

  return (
    <div>
      <PullToRefresh onRefresh={() => query.refetch()} />
      <PageHero
        eyebrow={t('Live chart')}
        title={t('Charts')}
        sub={t('The songs everyone is playing right now, refreshed continuously.')}
        image={heroImage}
        aura={aura}
        actions={
          <>
            <button type="button" onClick={() => playAll(0)} disabled={all.length === 0} className={buttonClasses({ variant: 'primary', className: 'h-11 px-5' })}>
              <Play size={17} fill="currentColor" aria-hidden /> {t('Play the chart')}
            </button>
            <Link to="/genres" className={buttonClasses({ variant: 'secondary', className: 'h-11 px-4' })}>
              <Sparkles size={17} aria-hidden /> {t('Browse genres')}
            </Link>
          </>
        }
        stats={[
          { label: t('Tracks'), value: total, hint: total > 0 ? t('in the chart') : t('warming up') },
          { label: t('Moves'), value: t('Live'), hint: t('every few minutes') },
          { label: t('Top genre'), value: genres[0] ?? '—', hint: genres[1] ? t('and {v0}', { v0: genres[1] }) : undefined },
          { label: t('Total plays'), value: all.reduce((sum, track) => sum + track.playback_count, 0), hint: t('across the chart') },
        ]}
      >
        {top.length > 0 && (
          <div className="mt-5">
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-[0.13em] text-ink-2">
                <TrendingUp size={14} aria-hidden /> {t('Top three right now')}
              </p>
              <span className="hidden items-center gap-1 text-[11.5px] text-ink-2 sm:flex">
                <Flame size={13} className="text-accent-text" aria-hidden /> {t('Tap a cover to play')}
              </span>
            </div>
            <div className="hscroll no-scrollbar -mx-4 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 lg:mx-0">
              {top.map((track, index) => (
                <PodiumCard key={track.id} track={track} rank={index + 1} onPlay={() => playAll(index)} />
              ))}
            </div>
          </div>
        )}
      </PageHero>

      <div className="mt-5 px-4">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 className="text-[22px] font-bold tracking-tight">{t('The full chart')}</h2>
            <p className="text-[13px] text-ink-2">{t('Ranked by plays. Every row is one tap from your queue.')}</p>
          </div>
          <Badge variant="success" className="gap-1.5">
            <span className="size-1.5 animate-pulse rounded-full bg-ok" aria-hidden /> {t('Live')}
          </Badge>
        </div>
      </div>

      <div className="mt-2">
        <TrackQueryList
          query={query}
          label={t('Charts')}
          href="/charts"
          ranked
          empty={{
            title: t('The charts are warming up'),
            body: t('Nothing here yet. Try again in a moment.'),
            action: <button type="button" className={buttonClasses({ variant: 'primary' })} onClick={() => void query.refetch()}>{t('Refresh')}</button>,
          }}
          footer={
            <p className="px-4 py-6 text-center text-[13px] text-ink-2">
              {t("That's the whole chart.")} <Link to="/genres" className="font-semibold text-accent-text">{t('Browse genres')}</Link> {t('for more.')}
            </p>
          }
        />
      </div>
    </div>
  );
}
