import { t } from '../lib/i18n';
import { Link } from 'react-router';
import { cn } from '../lib/cn';
import { formatCount } from '../lib/format';
import { artistPath, playlistPath } from '../lib/nav';
import type { Artist, Genre, Playlist } from '../lib/types';
import { Artwork } from './Artwork';

/** A round artist picture with their name and audience beneath. */
export function ArtistCard({ artist, className }: { artist: Artist; className?: string }) {
  return (
    <Link to={artistPath(artist)} className={cn('group flex min-w-0 flex-col items-center rounded-2xl p-2 text-center transition-colors hover:bg-surface-2/70', className)}>
      <div className="relative w-full">
        <div aria-hidden className="absolute inset-x-3 bottom-0 top-2 rounded-full bg-accent/0 blur-xl transition-colors duration-300 group-hover:bg-accent/20" />
        <Artwork art={{ small: artist.avatar_url, medium: artist.avatar_url, large: artist.avatar_url }} seed={`artist-${artist.id}`} round sizes="(min-width: 768px) 160px, 140px" className="relative w-full ring-2 ring-transparent transition-[box-shadow] group-hover:ring-line-strong" />
      </div>
      <span className="mt-2 flex min-h-6 w-full items-center justify-center truncate text-[14px] font-semibold">
        <span className="truncate">{artist.username}</span>
      </span>
      <span className="truncate text-[12px] text-ink-2">
        {artist.followers_count > 0 ? t("{count} followers", { count: formatCount(artist.followers_count) }) : t("Artist")}
      </span>
    </Link>
  );
}

/** A playlist cover with its title and curator. */
export function PlaylistCard({ playlist, className }: { playlist: Playlist; className?: string }) {
  return (
    <Link to={playlistPath(playlist.id)} className={cn('group block min-w-0 rounded-xl p-1.5 transition-colors hover:bg-surface-2/70', className)}>
      <span className="relative block overflow-hidden rounded-lg shadow-2">
        <Artwork art={{ small: playlist.artwork, medium: playlist.artwork, large: playlist.artwork }} seed={`playlist-${playlist.id}`} sizes="(min-width: 768px) 176px, 160px" className="w-full" />
        <span aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-70" />
        <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em] text-white backdrop-blur">
          {playlist.is_album ? t('Album') : t('Playlist')}
        </span>
        <span aria-hidden className="absolute bottom-2 right-2 grid size-9 place-items-center rounded-full bg-accent text-accent-ink opacity-0 shadow-2 transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden><path d="M8 5v14l11-7z" /></svg>
        </span>
      </span>
      <span className="mt-2 flex min-h-6 items-center text-[14px] font-semibold leading-snug">
        <span className="line-clamp-2">{playlist.title}</span>
      </span>
      <span className="block truncate text-[12.5px] text-ink-1">
        {playlist.artist.username} · {t("{count} tracks", { count: playlist.track_count })}
      </span>
    </Link>
  );
}

/** Same genre, same colours, every time: derived from the slug, with white text that is readable on every one. */
export function genreColors(slug: string): [string, string] {
  let hash = 0;
  for (let i = 0; i < slug.length; i += 1) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  return [`hsl(${hue} 52% 34%)`, `hsl(${(hue + 38) % 360} 58% 22%)`];
}

/** The same genre colour as an `R G B` triplet, for gradients and the aura. */
export function genreAura(slug: string): string {
  let hash = 0;
  for (let i = 0; i < slug.length; i += 1) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  const s = 0.52;
  const l = 0.42;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `${Math.round(f(0) * 255)} ${Math.round(f(8) * 255)} ${Math.round(f(4) * 255)}`;
}

export function GenreTile({ genre, className, to }: { genre: Genre; className?: string; to?: string }) {
  const [start, end] = genreColors(genre.slug);
  return (
    <Link
      to={to ?? `/genre/${genre.slug}`}
      className={cn('group relative flex min-h-24 flex-col justify-end overflow-hidden rounded-xl p-3.5 text-white shadow-1 transition-[transform,box-shadow] active:scale-[0.98] hover:shadow-2', className)}
      style={{ backgroundImage: `linear-gradient(135deg, ${start}, ${end})` }}
    >
      <span aria-hidden className="absolute -right-5 -top-5 size-20 rounded-full border border-white/10 bg-white/10 transition-transform duration-300 group-hover:scale-110" />
      <span aria-hidden className="absolute -bottom-6 -right-2 flex h-16 items-end gap-1 opacity-25">
        {[10, 22, 34, 18, 28, 14].map((height, index) => (
          <span key={index} className="w-1.5 rounded-full bg-white" style={{ height }} />
        ))}
      </span>
      <span aria-hidden className="absolute right-3 top-3 grid size-7 place-items-center rounded-full bg-white/15 opacity-0 transition-opacity group-hover:opacity-100">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden><path d="M8 5v14l11-7z" /></svg>
      </span>
      <span className="relative text-[17px] font-bold leading-tight">{t(genre.name)}</span>
      <span className="relative mt-0.5 text-[11px] font-medium text-white/70">{t('Listen')}</span>
    </Link>
  );
}
