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
    <Link to={artistPath(artist)} className={cn('group flex min-w-0 flex-col items-center text-center', className)}>
      <Artwork art={{ small: artist.avatar_url, medium: artist.avatar_url, large: artist.avatar_url }} seed={`artist-${artist.id}`} round sizes="(min-width: 768px) 160px, 140px" className="w-full" />
      <span className="mt-2 flex min-h-6 w-full items-center justify-center truncate text-[14px] font-medium">
        <span className="truncate">{artist.username}</span>
      </span>
      <span className="truncate text-[12.5px] text-ink-2">
        {artist.followers_count > 0 ? t("{count} followers", { count: formatCount(artist.followers_count) }) : t("Artist")}
      </span>
    </Link>
  );
}

/** A playlist cover with its title and curator. */
export function PlaylistCard({ playlist, className }: { playlist: Playlist; className?: string }) {
  return (
    <Link to={playlistPath(playlist.id)} className={cn('block min-w-0', className)}>
      <Artwork art={{ small: playlist.artwork, medium: playlist.artwork, large: playlist.artwork }} seed={`playlist-${playlist.id}`} sizes="(min-width: 768px) 176px, 160px" className="w-full shadow-1" />
      <span className="mt-2 flex min-h-6 items-center text-[14px] font-medium leading-snug">
        <span className="line-clamp-2">{playlist.title}</span>
      </span>
      <span className="block truncate text-[13px] text-ink-1">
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

export function GenreTile({ genre, className, to }: { genre: Genre; className?: string; to?: string }) {
  const [start, end] = genreColors(genre.slug);
  return (
    <Link
      to={to ?? `/genre/${genre.slug}`}
      className={cn('relative flex min-h-24 flex-col justify-end overflow-hidden rounded-xl p-3.5 text-white shadow-1 transition-transform active:scale-[0.98]', className)}
      style={{ backgroundImage: `linear-gradient(135deg, ${start}, ${end})` }}
    >
      <span aria-hidden className="absolute -right-5 -top-5 size-20 rounded-full bg-white/10" />
      <span className="relative text-[18px] font-bold leading-tight">{t(genre.name)}</span>
    </Link>
  );
}
