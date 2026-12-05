import { t } from '../lib/i18n';
import { ArrowDownUp, Heart, History, ListMusic, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatCount } from '../lib/format';
import { playlistPath } from '../lib/nav';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { playlistTracks, useLibrary } from '../stores/library';
import { usePrefs } from '../stores/prefs';
import { Avatar } from '../ui/Avatar';
import { Button, buttonClasses, IconButton } from '../ui/Button';
import { PageHero, usePageTitle } from '../ui/Page';
import { PlayControls } from '../ui/PlayControls';
import { PlaylistCover } from '../ui/PlaylistCover';
import { Segmented } from '../ui/Segmented';
import { EmptyState } from '../ui/States';
import { TrackList } from '../ui/TrackList';
import { ArtworkMosaic } from '../ui/ArtworkMosaic';
import { useArtworkAura } from '../ui/aura';
import { ownImage } from '../lib/sanitize';
import type { Track } from '../lib/types';

type Tab = 'playlists' | 'likes' | 'history';

function AccountStrip({ tracks }: { tracks: readonly Track[] }) {
  const { open } = useModals();
  const user = useAccount((s) => s.user);
  const stats = useAccount((s) => s.stats);
  if (!user) {
    return (
      <section className="relative mx-4 mt-4 overflow-hidden rounded-2xl border border-line bg-surface-1 p-4" aria-label={t("Account")}>
        <span aria-hidden className="pointer-events-none absolute -right-8 -top-8 size-32 rounded-full bg-accent/15 blur-2xl" />
        <div className="relative flex items-center gap-3">
          {tracks.length > 0 ? (
            <ArtworkMosaic tracks={tracks} count={4} className="w-16 shrink-0 sm:w-20" tilt={-8} />
          ) : (
            <span className="grid size-12 shrink-0 place-items-center rounded-full bg-accent/15 text-accent-text" aria-hidden><Sparkles size={20} /></span>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-bold leading-snug">{t("Keep your library everywhere")}</h2>
            <p className="mt-0.5 text-[13px] leading-snug text-ink-1">{t("Sign in with an email and password. Likes, history and picks follow you.")}</p>
          </div>
        </div>
        <Button variant="primary" onClick={() => open('auth', 'register')} className="relative mt-3 w-full sm:w-auto">
          {t("Sign up")}</Button>
      </section>
    );
  }
  return (
    <section className="mx-4 mt-4 flex items-center gap-3 rounded-2xl border border-line bg-surface-1 p-3.5" aria-label={t("Account")}>
      <Avatar size={44} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15.5px] font-bold leading-snug">{user.display_name}</p>
        <p className="truncate text-[12.5px] text-ink-1">{stats ? t("{plays} plays · {minutes} min listened · {likes} likes", { plays: formatCount(stats.plays), minutes: formatCount(stats.listened_minutes), likes: formatCount(stats.likes) }) : t("Synced to your account")}</p>
      </div>
      <Link to="/profile" className={buttonClasses({ variant: 'secondary', className: 'shrink-0 px-4' })}>
        {t("Profile")}</Link>
    </section>
  );
}

export default function LibraryPage() {
  usePageTitle(t("Your library"), { noindex: true, description: t("Your likes, playlists and listening history on Auralis.") });
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: Tab = raw === 'likes' || raw === 'history' ? raw : 'playlists';
  const { open } = useModals();
  const playlists = useLibrary((s) => s.playlists);
  const liked = useLibrary((s) => s.liked);
  const likedAt = useLibrary((s) => s.likedAt);
  const history = useLibrary((s) => s.history);
  const known = useLibrary((s) => s.tracks);
  const sort = usePrefs((s) => s.librarySort);

  const likes = useMemo(() => {
    const list = useLibrary.getState().likesList();
    if (sort === 'title') return [...list].sort((a, b) => a.title.localeCompare(b.title));
    if (sort === 'artist') return [...list].sort((a, b) => a.artist.username.localeCompare(b.artist.username) || a.title.localeCompare(b.title));
    return list;
    // `liked` and `likedAt` are what likesList reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liked, likedAt, sort]);
  const played = useMemo(() => history.map((entry) => known[entry.id] ?? liked[entry.id]).filter((t): t is Track => Boolean(t)), [history, known, liked]);
  const heroTracks = useMemo(() => [...likes, ...played].slice(0, 6), [likes, played]);
  const topTrack = heroTracks[0];
  const aura = useArtworkAura(topTrack?.artwork, topTrack?.id ?? 'library');
  const heroImage = ownImage(topTrack?.artwork.medium ?? topTrack?.artwork.small);

  const setTab = (next: Tab) =>
    setParams(
      (current) => {
        const copy = new URLSearchParams(current);
        if (next === 'playlists') copy.delete('tab');
        else copy.set('tab', next);
        return copy;
      },
      { replace: true }, // switching tabs inside the library is not a place to go Back to
    );

  return (
    <div>
      <PageHero
        eyebrow={t('On this device')}
        title={t("Your library")}
        sub={t('Your playlists, likes and history — kept close and ready to play.')}
        image={heroImage}
        aura={aura}
        actions={
          <>
            <Button variant="primary" icon={<Plus size={18} aria-hidden />} onClick={() => open('new-playlist')} className="h-11 px-5">
              {t('New playlist')}
            </Button>
            {tab === 'likes' && likes.length > 1 && (
              <IconButton label={t("Sort likes")} onClick={() => open('sort')} className="border border-white/15 bg-white/10 text-white backdrop-blur hover:bg-white/15">
                <ArrowDownUp size={20} aria-hidden />
              </IconButton>
            )}
          </>
        }
        stats={[
          { label: t('Playlists'), value: playlists.length, hint: t('made by you') },
          { label: t('Likes'), value: likes.length, hint: t('songs you love') },
          { label: t('History'), value: played.length, hint: t('recently played') },
          { label: t('Saved songs'), value: Object.keys(known).length, hint: t('on this device') },
        ]}
      />
      <AccountStrip tracks={heroTracks} />
      <div className="px-4 pb-3 pt-4">
        <Segmented
          label={t("Library section")}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'playlists', label: t("Playlists"), count: playlists.length },
            { value: 'likes', label: t("Likes"), count: likes.length },
            { value: 'history', label: t("History") },
          ]}
        />
      </div>

      {tab === 'playlists' &&
        (playlists.length === 0 ? (
          <section className="mx-4 overflow-hidden rounded-2xl border border-line bg-surface-1 p-5" aria-labelledby="empty-library">
            <div className="flex items-center gap-4">
              {heroTracks.length > 0 ? <ArtworkMosaic tracks={heroTracks} count={4} className="w-20 shrink-0" /> : <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-accent/15 text-accent-text" aria-hidden><ListMusic size={24} /></span>}
              <div className="min-w-0">
                <h2 id="empty-library" className="text-[19px] font-bold leading-tight tracking-tight">{t("Make your first playlist")}</h2>
                <p className="mt-1 text-[13px] leading-snug text-ink-1">{t("Collect songs for a mood, a trip or a friend. They live on this device, and recommendations are built from them.")}</p>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" icon={<Plus size={18} aria-hidden />} onClick={() => open('new-playlist')}>
                {t("New playlist")}</Button>
              <Link to="/search" className={buttonClasses({ variant: 'secondary' })}>{t('Find songs')}</Link>
            </div>
          </section>
        ) : (
          <ul className="grid grid-cols-2 gap-x-4 gap-y-6 px-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {playlists.map((playlist) => {
              const tracks = playlistTracks(playlist, known);
              return (
                <li key={playlist.id} className="min-w-0">
                  <Link to={playlistPath(playlist.id)} className="group block rounded-xl p-1 transition-colors hover:bg-surface-2/60">
                    <span className="relative block overflow-hidden rounded-lg shadow-1">
                      <PlaylistCover tracks={tracks} seed={playlist.id} cover={playlist.cover} className="w-full shadow-none transition-transform duration-300 group-hover:scale-[1.03]" />
                      <span aria-hidden className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2 pt-8 text-[10.5px] font-semibold text-white">
                        <span className="inline-flex items-center gap-1"><ListMusic size={12} aria-hidden /> {playlist.trackIds.length} {t('tracks')}</span>
                        <span className="grid size-8 place-items-center rounded-full bg-white/90 text-black"><Sparkles size={13} aria-hidden /></span>
                      </span>
                    </span>
                    <span className="mt-2 flex min-h-6 items-center px-0.5 text-[14px] font-semibold leading-snug">
                      <span className="line-clamp-2">{playlist.name}</span>
                    </span>
                    <span className="block px-0.5 text-[12.5px] text-ink-1">{t("Playlist")}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}

      {tab === 'likes' &&
        (likes.length === 0 ? (
          <EmptyState title={t("No likes yet")} body={t("Tap the heart on any song and it lands here, ready to play.")} action={<Link to="/charts" className={buttonClasses({ variant: 'primary' })}>{t("See what's trending")}</Link>} />
        ) : (
          <>
            <div className="flex items-center gap-2 px-4 pb-2 text-[12px] font-bold uppercase tracking-[0.12em] text-ink-2"><Heart size={14} aria-hidden className="text-accent-text" /> {t('Songs you love')}</div>
            <div className="px-4 pb-2">
              <PlayControls tracks={likes} label={t("Your likes")} href="/library?tab=likes" />
            </div>
            <TrackList tracks={likes} label={t("Your likes")} href="/library?tab=likes" />
          </>
        ))}

      {tab === 'history' &&
        (played.length === 0 ? (
          <EmptyState title={t("Nothing played yet")} body={t("What you listen to shows up here, newest first.")} action={<Link to="/" className={buttonClasses({ variant: 'primary' })}>{t("Find something to play")}</Link>} />
        ) : (
          <>
            <div className="flex items-center justify-between px-4 pb-2">
              <p className="flex items-center gap-1.5 text-[13px] text-ink-2"><History size={14} aria-hidden /> {t("Most recent")}{' '}{played.length} {' '}{t("on this device")}</p>
              <Button variant="ghost" icon={<Trash2 size={18} aria-hidden />} onClick={() => open('confirm', 'clear-history')} className="px-3 text-ink-1">
                {t("Clear")}</Button>
            </div>
            <TrackList tracks={played} label={t("Recently played")} href="/library?tab=history" />
          </>
        ))}
    </div>
  );
}
