import { LanguageSelect } from '../ui/LanguageSelect';
import { t, useLocale } from '../lib/i18n';
import { Activity, ChevronRight, Download, FileDown, FileUp, Heart, Info, Languages, Monitor, Moon, Pencil, Play, Repeat, ShieldCheck, Smartphone, Sun, Trash2, UserX, type LucideIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ownImage } from '../lib/sanitize';
import { useInstall } from '../lib/install';
import { useModals } from '../modals/useModals';
import { useAccount } from '../stores/account';
import { useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { toast } from '../stores/toast';
import { useTheme } from '../theme';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { PageHero, usePageTitle } from '../ui/Page';
import { Badge } from '../ui/shadcn/badge';
import { Switch } from '../ui/Switch';

function Row({ icon: Icon, label, hint, onClick, to, trailing, tone }: { icon: LucideIcon; label: string; hint?: string; onClick?: () => void; to?: string; trailing?: ReactNode; tone?: 'danger' }) {
  const body = (
    <>
      <Icon size={22} aria-hidden className={tone === 'danger' ? 'text-danger' : 'text-ink-1'} />
      <span className="min-w-0 flex-1 text-left">
        <span className={`block truncate text-[16px] font-medium ${tone === 'danger' ? 'text-danger' : ''}`}>{label}</span>
        {hint && <span className="line-clamp-2 block text-[13px] leading-snug text-ink-2">{hint}</span>}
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
      <h2 className="px-4 pb-2 text-[12px] font-bold uppercase tracking-[0.13em] text-ink-2">{title}</h2>
      <div className="mx-4 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface-1 shadow-1 [&>*]:px-4 [&>*]:rounded-none">{children}</div>
    </section>
  );
}

export default function Profile() {
  const locale = useLocale();
  usePageTitle(t('Profile'), { noindex: true, description: t('Your Auralis account and listening stats.') });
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
    toast.success(t('Library exported'));
  };
  const importLibrary = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      const counts = useLibrary.getState().importJson(await picked.text());
      toast.success(t('Imported {v0} likes, {v1} playlists', { v0: counts.likes, v1: counts.playlists }));
    } catch {
      toast.error(t("That file isn't an Auralis library export."));
    }
    if (file.current) file.current.value = '';
  };

  const themeHint = choice === 'system' ? t('Matches your device') : choice === 'light' ? t('Light') : t('Dark');
  const ThemeIcon = choice === 'system' ? Monitor : choice === 'light' ? Sun : Moon;
  const avatar = ownImage(user?.avatar_url);

  return (
    <div>
      <PageHero
        eyebrow={t('Your corner')}
        title={t('Profile')}
        sub={user ? t('Your account, your sound. Everything here follows you to the next device.') : t('Make Auralis yours: an account keeps your likes, history and picks in sync.')}
        image={avatar}
        aura="232 163 61"
        actions={
          user ? (
            <Button variant="secondary" icon={<Pencil size={17} aria-hidden />} onClick={() => open('edit-profile')} className="h-11 px-4">
              {t('Edit profile')}
            </Button>
          ) : (
            <>
              <Button variant="primary" onClick={() => open('auth', 'register')} className="h-11 px-4">{t('Create account')}</Button>
              <Button variant="secondary" onClick={() => open('auth', 'login')} className="h-11 px-4">{t('Sign in')}</Button>
            </>
          )
        }
        stats={[
          { label: t('Plays'), value: stats?.plays ?? 0, hint: t('all time') },
          { label: t('Minutes'), value: stats?.listened_minutes ?? 0, hint: t('listened') },
          { label: t('Likes'), value: stats?.likes ?? 0, hint: t('saved') },
          { label: t('Account'), value: user ? t('Synced') : t('Guest'), hint: user ? t('on every device') : t('this device only') },
        ]}
      />

      <section className="mx-4 mt-4 overflow-hidden rounded-2xl border border-line bg-surface-1" aria-label={t('Account')}>
        {user ? (
          <div className="flex items-center gap-3.5 p-4">
            <Avatar size={56} className="shadow-2" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[18px] font-bold leading-tight">{user.display_name}</p>
              <p className="truncate text-[13px] text-ink-1">{user.email}</p>
            </div>
            <Badge variant="success" className="shrink-0 font-bold">
              <ShieldCheck size={12} aria-hidden /> {t('Synced')}
            </Badge>
          </div>
        ) : (
          <div className="relative p-4">
            <span aria-hidden className="pointer-events-none absolute -right-10 -top-10 size-36 rounded-full bg-accent/15 blur-2xl" />
            <div className="relative flex items-center gap-3.5">
              <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-full bg-accent/15 text-accent-text"><Play size={22} /></span>
              <div className="min-w-0">
                <h2 className="text-[18px] font-bold leading-tight">{t('Sync your music')}</h2>
                <p className="mt-0.5 text-[13px] leading-snug text-ink-1">{t('Sign in with an email and password. No codes, no waiting.')}</p>
              </div>
            </div>
            <p className="relative mt-3 text-[12.5px] leading-snug text-ink-2">{t('Your likes, history and searches are saved to your account and shape your picks on every device.')}</p>
          </div>
        )}
      </section>

      {user?.role === 'admin' && (
        <div className="mx-4 mt-4">
          <Link to="/admin" className="flex min-h-14 items-center justify-between rounded-xl border border-accent/30 bg-accent/10 px-4 font-semibold text-accent-text">
            <span>{t('Admin panel')}</span>
            <ShieldCheck size={20} aria-hidden />
          </Link>
        </div>
      )}

      <Group title={t('Preferences')}>
        <Row icon={ThemeIcon} label={t('Appearance')} hint={themeHint} onClick={() => open('theme')} />
        <Row icon={Repeat} label={t('Autoplay')} hint={t('Keep playing similar music when the queue ends')} trailing={<Switch checked={autoplay} onChange={(on) => usePlayer.getState().setAutoplay(on)} label={t('Autoplay')} />} />
        {!install.installed && <Row icon={Smartphone} label={t('Install the app')} hint={t('Full screen, lock-screen controls, works offline')} onClick={() => open('install')} />}
        <div className="flex min-h-14 w-full items-center gap-4 px-4">
          <Languages size={22} aria-hidden className="shrink-0 text-ink-1" />
          <span className="min-w-0 flex-1 text-[16px] font-medium">{t('Language')}</span>
          <LanguageSelect />
        </div>
      </Group>

      <section className="mx-4 mt-6 rounded-2xl border border-line bg-surface-1 p-4" aria-labelledby="interests-title">
        <div className="flex items-start gap-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-accent/15 text-accent-text"><Heart size={18} /></span>
          <div className="min-w-0">
            <h2 id="interests-title" className="text-[16px] font-bold leading-tight">{t('Interests')}</h2>
            <p className="mt-0.5 text-[12.5px] leading-snug text-ink-2">{t('Pick a few sounds. Home uses them to shape what you hear first.')}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {['uzbek', 'pop', 'hiphop', 'electronic', 'rock', 'jazz'].map((genre) => {
            const active = locale.interests.includes(genre);
            return (
              <button key={genre} type="button" aria-pressed={active} onClick={() => locale.setInterests(active ? locale.interests.filter((v) => v !== genre) : [...locale.interests, genre])} className={`inline-flex min-h-11 items-center rounded-full px-4 text-[14px] font-semibold transition-colors ${active ? 'border border-accent/50 bg-accent/15 text-ink-0' : 'bg-surface-2 text-ink-1 hover:bg-surface-3'}`}>
                {t(genre)}
              </button>
            );
          })}
        </div>
      </section>

      <Group title={t('Your data')}>
        <Row icon={FileDown} label={t('Export library')} hint={t('Save likes, playlists and history to a file')} onClick={exportLibrary} />
        <Row icon={FileUp} label={t('Import library')} hint={t('Restore from an exported file')} onClick={() => file.current?.click()} />
        <Row icon={Trash2} tone="danger" label={t('Remove library from this device')} onClick={() => open('confirm', 'clear-device')} />
        {user && <Row icon={UserX} tone="danger" label={t('Delete my account')} hint={t('Erases your account and everything saved with it')} onClick={() => open('confirm', 'delete-account')} />}
      </Group>
      <input ref={file} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-hidden onChange={(event) => void importLibrary(event.target.files?.[0])} />

      <Group title={t('About Auralis')}>
        <Row icon={Activity} label={t('Service status')} hint={t('Live checks and 90 days of history')} to="/status" />
        <Row icon={Info} label={t('About')} to="/about" />
        <Row icon={ShieldCheck} label={t('Privacy')} to="/privacy" />
        <Row icon={Download} label={t('Terms and copyright')} to="/terms" />
      </Group>

      {user && (
        <div className="mx-4 mt-6">
          <Button variant="secondary" block onClick={() => open('confirm', 'sign-out')}>
            {t('Sign out')}
          </Button>
        </div>
      )}
      <p className="mt-6 px-4 text-center text-[12px] text-ink-2">{t('Auralis')}{' '}{__APP_VERSION__}</p>
    </div>
  );
}
