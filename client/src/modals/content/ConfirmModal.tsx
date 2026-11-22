import { t } from '../../lib/i18n';
import { useState } from 'react';
import { useLibrary } from '../../stores/library';
import { toast } from '../../stores/toast';
import { AccountFormError, useAccount } from '../../stores/account';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Switch } from '../../ui/Switch';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

interface Copy {
  title: string;
  body: string;
  confirm: string;
}

const COPY: Record<string, (name: string) => Copy> = {
  'delete-playlist': (name) => ({ title: t("Delete “{v0}”?", { v0: name }), body: t("The playlist is removed from this device. The tracks themselves are not affected."), confirm: 'Delete' }),
  'clear-history': () => ({ title: t("Clear your listening history?"), body: t("Recently played on this device is emptied. Your likes and playlists stay."), confirm: 'Clear history' }),
  'clear-device': () => ({ title: t("Remove your library from this device?"), body: t("Likes, playlists and history on this device are erased. If you are signed in, your account keeps its copy."), confirm: 'Remove it' }),
  'sign-out': () => ({ title: t("Sign out?"), body: t("You can sign back in any time with your email and password."), confirm: 'Sign out' }),
  'remove-like': () => ({ title: t("Remove from your likes?"), body: t("It will no longer show in your liked songs."), confirm: 'Remove' }),
  'delete-account': () => ({ title: t("Delete your account?"), body: t("This erases your account, your sign-ins, your listening history, likes and searches from our servers, and it cannot be undone. Enter your password to confirm."), confirm: 'Delete account' }),
};

/** Ask before anything that cannot be undone. The action is part of the URL, so a refresh keeps the question. */
export default function ConfirmModal({ args }: ModalContentProps) {
  const [action = '', id = ''] = args;
  const { close, goTo } = useModals();
  const playlist = useLibrary((s) => s.playlists.find((p) => p.id === id));
  const [wipe, setWipe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const copy = (COPY[action] ?? COPY['clear-history']!)(playlist?.name ?? 'this playlist');

  const run = async () => {
    setBusy(true);
    try {
      if (action === 'delete-playlist') {
        useLibrary.getState().deletePlaylist(id);
        toast.success(t("Playlist deleted"));
        if (window.location.pathname === `/playlist/${id}`) {
          goTo('/library');
          return;
        }
      } else if (action === 'clear-history') {
        useLibrary.getState().clearHistory();
        toast.success(t("History cleared"));
      } else if (action === 'clear-device') {
        useLibrary.getState().wipe();
        toast.success(t("Library removed from this device"));
      } else if (action === 'sign-out') {
        await useAccount.getState().logout({ wipeDevice: wipe });
        toast.success(t("Signed out"));
      } else if (action === 'delete-account') {
        await useAccount.getState().deleteAccount(password);
        toast.success(t("Your account was deleted"));
      } else if (action === 'remove-like') {
        const track = useLibrary.getState().liked[id];
        if (track) useLibrary.getState().toggleLike(track);
      }
      close();
    } catch (error) {
      setProblem(error instanceof AccountFormError ? error.message : t("That didn't work. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-5 pb-5 pt-6">
      <h2 className="text-[19px] font-bold leading-snug">{copy.title}</h2>
      <p className="mt-2 text-[15px] leading-relaxed text-ink-1">{copy.body}</p>
      {action === 'delete-account' && (
        <Field
          className="mt-4"
          label={t("Password")}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            setProblem(null);
          }}
          error={problem}
          data-autofocus
        />
      )}
      {problem && action !== 'delete-account' && (
        <p role="alert" className="mt-3 text-[14px] text-danger">
          {problem}
        </p>
      )}
      {action === 'sign-out' && (
        <div className="mt-4 flex items-center gap-3 rounded-xl bg-surface-2 py-1 pl-4 pr-2">
          <p className="min-w-0 flex-1 text-[14px] leading-snug">{t("Also remove my library from this device")}</p>
          <Switch checked={wipe} onChange={setWipe} label={t("Also remove my library from this device")} />
        </div>
      )}
      <div className="mt-6 flex gap-3">
        <Button variant="secondary" className="flex-1" onClick={close} data-autofocus={action === 'delete-account' ? undefined : true}>
          {t("Cancel")}</Button>
        <Button variant={action === 'sign-out' ? 'primary' : 'danger'} className="flex-1" onClick={() => void run()} loading={busy} disabled={action === 'delete-account' && password.length === 0}>
          {t(copy.confirm)}
        </Button>
      </div>
    </div>
  );
}
