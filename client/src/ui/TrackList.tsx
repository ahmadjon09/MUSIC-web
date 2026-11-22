import { t } from '../lib/i18n';
import type { UseInfiniteQueryResult, InfiniteData } from '@tanstack/react-query';
import { useCallback, useMemo, type ReactNode } from 'react';
import { flattenTracks } from '../data/queries';
import type { Track, TrackList as TrackPage } from '../lib/types';
import { usePlayer } from '../stores/player';
import { EmptyState, ErrorState } from './States';
import { ROW_HEIGHT, TrackRow, TrackRowSkeleton } from './TrackRow';
import { VirtualList } from './VirtualList';

/** Play `tracks` from `index`; pressing the row that is already current pauses or resumes it. */
export function usePlayFrom(tracks: readonly Track[], label: string, href: string) {
  return useCallback(
    (index: number) => {
      const player = usePlayer.getState();
      const track = tracks[index];
      if (!track) return;
      if (player.queue[player.index]?.id === track.id) {
        player.toggle();
        return;
      }
      player.playQueue([...tracks], index, { label, href });
    },
    [tracks, label, href],
  );
}

interface TrackListProps {
  tracks: readonly Track[];
  /** Where these tracks come from, shown as the queue's origin and used for "listened from". */
  label: string;
  href: string;
  hasMore?: boolean;
  fetchingMore?: boolean;
  onMore?: () => void;
  ranked?: boolean;
  /** Replace the heart and menu on every row. */
  trailing?: (track: Track, index: number) => ReactNode;
  footer?: ReactNode;
}

/** Rows for `tracks`, virtualised, paged by `onMore`, with a calm end-of-list. */
export function TrackList({ tracks, label, href, hasMore = false, fetchingMore = false, onMore, ranked = false, trailing, footer }: TrackListProps) {
  const play = usePlayFrom(tracks, label, href);
  const more = useCallback(() => {
    if (hasMore && !fetchingMore) onMore?.();
  }, [hasMore, fetchingMore, onMore]);
  return (
    <div>
      <VirtualList
        items={tracks}
        rowHeight={ROW_HEIGHT}
        label={label}
        getKey={(track) => track.id}
        onEnd={hasMore ? more : undefined}
        render={(track, index) => (
          <TrackRow track={track} rank={ranked ? index + 1 : undefined} onPlay={() => play(index)} trailing={trailing?.(track, index)} />
        )}
      />
      {fetchingMore && <TrackRowSkeleton count={3} />}
      {hasMore && !fetchingMore && onMore && (
        // The list loads itself as the end comes into view; this is the same thing for
        // anyone who cannot scroll (keyboard, switch access) and a fallback if it stalls.
        <div className="grid place-items-center py-4">
          <button type="button" onClick={onMore} className="min-h-11 rounded-full px-5 text-[14px] font-semibold text-accent-text hover:bg-surface-2">
            {t("Show more")}</button>
        </div>
      )}
      {!hasMore && tracks.length > 0 && footer}
    </div>
  );
}

/**
 * A paged track query, with every state designed: skeleton rows while loading, a plain
 * message when it fails (and the tracks already loaded stay), an empty state when there
 * is nothing, and the list when there is.
 */
export function TrackQueryList({
  query,
  label,
  href,
  empty,
  ranked,
  trailing,
  skeletonRows = 8,
  footer,
}: {
  query: UseInfiniteQueryResult<InfiniteData<TrackPage>, Error>;
  label: string;
  href: string;
  empty: { title: string; body?: string; action?: ReactNode };
  ranked?: boolean;
  trailing?: (track: Track, index: number) => ReactNode;
  skeletonRows?: number;
  footer?: ReactNode;
}) {
  const tracks = useMemo(() => flattenTracks(query.data), [query.data]);
  if (query.isPending && query.fetchStatus !== 'idle') return <TrackRowSkeleton count={skeletonRows} />;
  if (query.isError && tracks.length === 0) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (tracks.length === 0) return <EmptyState title={empty.title} body={empty.body} action={empty.action} />;
  return (
    <>
      <TrackList
        tracks={tracks}
        label={label}
        href={href}
        ranked={ranked}
        trailing={trailing}
        hasMore={Boolean(query.hasNextPage)}
        fetchingMore={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
        footer={footer}
      />
      {query.isError && (
        <div className="px-4 pb-4">
          <ErrorState error={query.error} onRetry={() => void query.fetchNextPage()} compact />
        </div>
      )}
    </>
  );
}
