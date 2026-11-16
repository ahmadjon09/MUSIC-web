import { Activity, ChevronRight, Download, FileDown, FileUp, Info, Moon, Pencil, Repeat, ShieldCheck, Smartphone, Sun, Monitor, Trash2, UserX, type LucideIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { formatCount } from '../lib/format';
import { useInstall } from '../lib/install';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { toast } from '../stores/toast';
import { useTheme } from '../theme';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { PageHeader, usePageTitle } from '../ui/Page';
import { Switch } from '../ui/Switch';

function Row({ icon: Icon, label, hint, onClick, to, trailing, tone }: { icon: LucideIcon; label: string; hint?: string; onClick?: () => void; to?: string; trailing?: ReactNode; tone?: 'danger' }) {
  const body = (
    <>
      <Icon size={22} aria-hidden className={tone === 'danger' ? 'text-danger' : 'text-ink-1'} />
      <span className="min-w-0 flex-1 text-left">
        <span className={`block truncate text-[16px] font-medium ${tone === 'danger' ? 'text-danger' : ''}`}>{label}</span>
        {hint && <span className="block truncate text-[13px] text-ink-2">{hint}</span>}
      </span>
      {trailing ?? (onClick || to ? <ChevronRight size={20} aria-hidden className="text-ink-2" /> : null)}
    </>
  );
  const cls = 'flex min-h-14 w-full items-center gap-4 px-4 transition-colors hover:bg-surface-2 active:bg-surface-3';
  return to ? (
    <Link to={to} className={cls}>
      {body}
    </Link>
  ) : onClick ? (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  ) : (
    <div className={cls.replace('hover:bg-surface-2 active:bg-surface-3', '')}>{body}</div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6" aria-label={title}>
      <h2 className="px-4 pb-2 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-2">{title}</h2>
      <div className="mx-4 divide-y divide-line overflow-hidden rounded-xl bg-surface-1 shadow-1 [&>*]:px-4 [&>*]:rounded-none [&_a]:px-4 [&_button]:px-4">{children}</div>
    </section>
  );
}

export default function Profile() {
  usePageTitle('Profile');
  const { open } = useModals();
  const user = useAccount((s) => s.user);
  const stats = useAccount((s) => s.stats);
  const choice = useTheme((s) => s.choice);
  const autoplay = usePlayer((s) => s.autoplay);
  const install = useInstall();
  const file = useRef<HTMLInputElement>(null);

  const exportLibrary = () => {
    const blob = new Blob([useLibrary.getState().exportJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: `auralis-library-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast.success('Library exported');
  };
  const importLibrary = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      const counts = useLibrary.getState().importJson(await picked.text());
      toast.success(`Imported ${counts.likes} likes, ${counts.playlists} playlists`);
    } catch {
      toast.error("That file isn't an Auralis library export.");
    }
    if (file.current) file.current.value = '';
  };

  const themeHint = choice === 'system' ? 'Matches your device' : choice === 'light' ? 'Light' : 'Dark';
  const ThemeIcon = choice === 'system' ? Monitor : choice === 'light' ? Sun : Moon;

  return (
    <div>
      <PageHeader title="Profile" />

      <section className="mx-4 rounded-2xl bg-surface-2 p-5" aria-label="Account">
        {user ? (
          <>
            <div className="flex items-center gap-4">
              <Avatar size={72} className="shadow-2" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[22px] font-bold leading-tight">{user.display_name}</p>
                <p className="truncate text-[14px] text-ink-1">{user.email}</p>
              </div>
            </div>
            <div className="mt-4">
              <Button variant="secondary" block onClick={() => open('edit-profile')}>
                <Pencil size={18} aria-hidden />
                Edit profile
              </Button>
            </div>
            {stats && (
              <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                {[
                  ['Plays', formatCount(stats.plays)],
                  ['Minutes', formatCount(stats.listened_minutes)],
                  ['Likes', formatCount(stats.likes)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg bg-surface-1 py-2.5">
                    <dd className="text-[20px] font-bold tabular-nums">{value}</dd>
                    <dt className="text-[12px] text-ink-2">{label}</dt>
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-3 text-[13px] leading-snug text-ink-2">Your likes, history and searches are saved to your account and shape your picks on every device.</p>
          </>
        ) : (
          <>
            <div className="flex items-center gap-4">
              <span className="grid size-[72px] shrink-0 place-items-center rounded-full bg-surface-3 text-ink-2">
                <Avatar size={40} />
              </span>
              <div className="min-w-0">
                <p className="text-[20px] font-bold leading-tight">Sync your music</p>
                <p className="text-[14px] leading-snug text-ink-1">Sign in with an email and password. No codes, no waiting.</p>
              </div>
            </div>
            <div className="mt-4 flex gap-3">
              <Button variant="primary" className="flex-1" onClick={() => open('auth', 'register')}>
                Create account
              </Button>
              <Button variant="secondary" className="flex-1" onClick={() => open('auth', 'login')}>
                Sign in
              </Button>
            </div>
          </>
        )}
      </section>

      <Group title="Preferences">
        <Row icon={ThemeIcon} label="Appearance" hint={themeHint} onClick={() => open('theme')} />
        <Row icon={Repeat} label="Autoplay" hint="Keep playing similar music when the queue ends" trailing={<Switch checked={autoplay} onChange={(on) => usePlayer.getState().setAutoplay(on)} label="Autoplay" />} />
        {!install.installed && <Row icon={Smartphone} label="Install the app" hint="Full screen, lock-screen controls, works offline" onClick={() => open('install')} />}
      </Group>

      <Group title="Your data">
        <Row icon={FileDown} label="Export library" hint="Save likes, playlists and history to a file" onClick={exportLibrary} />
        <Row icon={FileUp} label="Import library" hint="Restore from an exported file" onClick={() => file.current?.click()} />
        <Row icon={Trash2} tone="danger" label="Remove library from this device" onClick={() => open('confirm', 'clear-device')} />
        {user && <Row icon={UserX} tone="danger" label="Delete my account" hint="Erases your account and everything saved with it" onClick={() => open('confirm', 'delete-account')} />}
      </Group>
      <input ref={file} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-hidden onChange={(event) => void importLibrary(event.target.files?.[0])} />

      <Group title="About Auralis">
        <Row icon={Activity} label="Service status" hint="Live checks and 90 days of history" to="/status" />
        <Row icon={Info} label="About" to="/about" />
        <Row icon={ShieldCheck} label="Privacy" to="/privacy" />
        <Row icon={Download} label="Terms and copyright" to="/terms" />
      </Group>

      {user && (
        <div className="mx-4 mt-6">
          <Button variant="secondary" block onClick={() => open('confirm', 'sign-out')}>
            Sign out
          </Button>
        </div>
      )}
      <p className="mt-6 px-4 text-center text-[12px] text-ink-2">Auralis {__APP_VERSION__}</p>
    </div>
  );
}
