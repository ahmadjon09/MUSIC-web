import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useTrack } from '../data/queries';
import type { Track } from '../lib/types';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { Artwork } from '../ui/Artwork';

/** A tappable line in a sheet: icon, label, optional hint, optional trailing control. 56px tall. */
export function MenuRow({
  icon: Icon,
  label,
  hint,
  onClick,
  tone = 'default',
  trailing,
  disabled,
  role,
  checked,
}: {
  icon?: LucideIcon;
  label: string;
  hint?: string;
  onClick: () => void;
  tone?: 'default' | 'danger' | 'accent';
  trailing?: ReactNode;
  disabled?: boolean;
  role?: 'menuitem' | 'radio';
  checked?: boolean;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === 'radio' ? checked : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex min-h-14 w-full items-center gap-4 rounded-lg px-3 text-left text-[16px] transition-colors hover:bg-surface-2 active:bg-surface-3 disabled:opacity-50',
        tone === 'danger' && 'text-danger',
        tone === 'accent' && 'text-accent-text',
      )}
    >
      {Icon && <Icon size={22} aria-hidden className={cn('shrink-0', tone === 'default' ? 'text-ink-1' : '')} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        {hint && <span className="block text-[13px] leading-snug text-ink-2 line-clamp-2">{hint}</span>}
      </span>
      {trailing}
    </button>
  );
}

/** The track a sheet is about: cover, title, artist. */
export function TrackSummary({ track }: { track: Track }) {
  return (
    <div className="flex items-center gap-3 px-4 pb-3 pt-1">
      <Artwork art={track.artwork} seed={track.id} sizes="56px" className="size-14 shrink-0" />
      <div className="min-w-0">
        <p className="truncate text-[16px] font-semibold leading-snug">{track.title}</p>
        <p className="truncate text-[14px] leading-snug text-ink-1">{track.artist.username}</p>
      </div>
    </div>
  );
}

/**
 * A track by id, found as cheaply as possible: the queue, then the library, then the
 * session cache, and only then the network. A sheet opened from a row should open with
 * the track already in it.
 */
export function useKnownTrack(id: string | undefined): { track: Track | undefined; loading: boolean; failed: boolean } {
  const fromQueue = usePlayer((state) => (id ? state.queue.find((t) => t.id === id) : undefined));
  const fromLibrary = useLibrary((state) => (id ? (state.liked[id] ?? state.tracks[id]) : undefined));
  const local = fromQueue ?? fromLibrary;
  const query = useTrack(id ?? '', !local);
  const track = local ?? query.data;
  return { track, loading: !track && query.isPending && Boolean(id), failed: !track && query.isError };
}

/** Header strip of a sheet: a title and a close button on one 56px line. */
export function SheetTitle({ children }: { children: ReactNode }) {
  return <h2 className="px-4 pb-2 pt-1 text-[19px] font-bold">{children}</h2>;
}
