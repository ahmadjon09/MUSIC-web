import { ArrowDownUp, Plus, Trash2 } from 'lucide-react';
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
import { PageHeader, usePageTitle } from '../ui/Page';
import { PlayControls } from '../ui/PlayControls';
import { PlaylistCover } from '../ui/PlaylistCover';
import { Segmented } from '../ui/Segmented';
import { EmptyState } from '../ui/States';
import { TrackList } from '../ui/TrackList';
import type { Track } from '../lib/types';

type Tab = 'playlists' | 'likes' | 'history';

function AccountStrip() {
  const { open } = useModals();
  const user = useAccount((s) => s.user);
  const stats = useAccount((s) => s.stats);
  if (!user) {
    return (
      <section className="mx-4 mb-4 flex items-center gap-4 rounded-2xl bg-surface-2 p-4" aria-label="Account">
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-bold leading-snug">Keep your library everywhere</h2>
          <p className="mt-0.5 text-[13.5px] leading-snug text-ink-1">Sign in with an email and password. Likes, history and picks follow you.</p>
        </div>
        <Button variant="primary" onClick={() => open('auth', 'register')} className="shrink-0">
          Sign up
        </Button>
      </section>
    );
  }
  return (
    <section className="mx-4 mb-4 flex items-center gap-3 rounded-2xl bg-surface-2 p-3.5" aria-label="Account">
      <Avatar size={44} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px] font-bold leading-snug">{user.display_name}</p>
        <p className="truncate text-[13px] text-ink-1">{stats ? `${formatCount(stats.plays)} plays · ${formatCount(stats.listened_minutes)} min listened · ${formatCount(stats.likes)} likes` : 'Synced to your account'}</p>
      </div>
      <Link to="/profile" className={buttonClasses({ variant: 'secondary', className: 'shrink-0 px-4' })}>
        Profile
      </Link>
    </section>
  );
}

export default function LibraryPage() {
  usePageTitle('Your library');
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
      <PageHeader
        title="Your library"
        actions={
          <div className="flex items-center">
            {tab === 'likes' && likes.length > 1 && (
              <IconButton label="Sort likes" onClick={() => open('sort')}>
                <ArrowDownUp size={22} aria-hidden />
              </IconButton>
            )}
            <IconButton label="New playlist" onClick={() => open('new-playlist')}>
              <Plus size={26} aria-hidden />
            </IconButton>
          </div>
        }
      />
      <AccountStrip />
      <div className="px-4 pb-3">
        <Segmented
          label="Library section"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'playlists', label: 'Playlists', count: playlists.length },
            { value: 'likes', label: 'Likes', count: likes.length },
            { value: 'history', label: 'History' },
          ]}
        />
      </div>

      {tab === 'playlists' &&
        (playlists.length === 0 ? (
          <EmptyState
            title="Make your first playlist"
            body="Collect songs for a mood, a trip or a friend. They live on this device, and recommendations are built from them."
            action={
              <Button variant="primary" icon={<Plus size={20} aria-hidden />} onClick={() => open('new-playlist')}>
                New playlist
              </Button>
            }
          />
        ) : (
          <ul className="grid grid-cols-2 gap-x-4 gap-y-6 px-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {playlists.map((playlist) => {
              const tracks = playlistTracks(playlist, known);
              return (
                <li key={playlist.id} className="min-w-0">
                  <Link to={playlistPath(playlist.id)} className="block">
                    <PlaylistCover tracks={tracks} seed={playlist.id} cover={playlist.cover} className="w-full shadow-1" />
                    <span className="mt-2 flex min-h-6 items-center text-[14px] font-medium leading-snug">
                      <span className="line-clamp-2">{playlist.name}</span>
                    </span>
                    <span className="block text-[13px] text-ink-1">
                      {playlist.trackIds.length} {playlist.trackIds.length === 1 ? 'track' : 'tracks'}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}

      {tab === 'likes' &&
        (likes.length === 0 ? (
          <EmptyState title="No likes yet" body="Tap the heart on any song and it lands here, ready to play." action={<Link to="/charts" className={buttonClasses({ variant: 'primary' })}>See what's trending</Link>} />
        ) : (
          <>
            <div className="px-4 pb-2">
              <PlayControls tracks={likes} label="Your likes" href="/library?tab=likes" />
            </div>
            <TrackList tracks={likes} label="Your likes" href="/library?tab=likes" />
          </>
        ))}

      {tab === 'history' &&
        (played.length === 0 ? (
          <EmptyState title="Nothing played yet" body="What you listen to shows up here, newest first." action={<Link to="/" className={buttonClasses({ variant: 'primary' })}>Find something to play</Link>} />
        ) : (
          <>
            <div className="flex items-center justify-between px-4 pb-2">
              <p className="text-[13px] text-ink-2">Most recent {played.length} on this device</p>
              <Button variant="ghost" icon={<Trash2 size={18} aria-hidden />} onClick={() => open('confirm', 'clear-history')} className="px-3 text-ink-1">
                Clear
              </Button>
            </div>
            <TrackList tracks={played} label="Recently played" href="/library?tab=history" />
          </>
        ))}
    </div>
  );
}
