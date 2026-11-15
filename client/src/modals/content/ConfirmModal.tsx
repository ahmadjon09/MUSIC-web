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
  'delete-playlist': (name) => ({ title: `Delete “${name}”?`, body: 'The playlist is removed from this device. The tracks themselves are not affected.', confirm: 'Delete' }),
  'clear-history': () => ({ title: 'Clear your listening history?', body: 'Recently played on this device is emptied. Your likes and playlists stay.', confirm: 'Clear history' }),
  'clear-device': () => ({ title: 'Remove your library from this device?', body: 'Likes, playlists and history on this device are erased. If you are signed in, your account keeps its copy.', confirm: 'Remove it' }),
  'sign-out': () => ({ title: 'Sign out?', body: 'You can sign back in any time with your email and password.', confirm: 'Sign out' }),
  'remove-like': () => ({ title: 'Remove from your likes?', body: 'It will no longer show in your liked songs.', confirm: 'Remove' }),
  'delete-account': () => ({ title: 'Delete your account?', body: 'This erases your account, your sign-ins, your listening history, likes and searches from our servers, and it cannot be undone. Enter your password to confirm.', confirm: 'Delete account' }),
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
        toast.success('Playlist deleted');
        if (window.location.pathname === `/playlist/${id}`) {
          goTo('/library');
          return;
        }
      } else if (action === 'clear-history') {
        useLibrary.getState().clearHistory();
        toast.success('History cleared');
      } else if (action === 'clear-device') {
        useLibrary.getState().wipe();
        toast.success('Library removed from this device');
      } else if (action === 'sign-out') {
        await useAccount.getState().logout({ wipeDevice: wipe });
        toast.success('Signed out');
      } else if (action === 'delete-account') {
        await useAccount.getState().deleteAccount(password);
        toast.success('Your account was deleted');
      } else if (action === 'remove-like') {
        const track = useLibrary.getState().liked[id];
        if (track) useLibrary.getState().toggleLike(track);
      }
      close();
    } catch (error) {
      setProblem(error instanceof AccountFormError ? error.message : "That didn't work. Try again in a moment.");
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
          label="Password"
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
          <p className="min-w-0 flex-1 text-[14px] leading-snug">Also remove my library from this device</p>
          <Switch checked={wipe} onChange={setWipe} label="Also remove my library from this device" />
        </div>
      )}
      <div className="mt-6 flex gap-3">
        <Button variant="secondary" className="flex-1" onClick={close} data-autofocus={action === 'delete-account' ? undefined : true}>
          Cancel
        </Button>
        <Button variant={action === 'sign-out' ? 'primary' : 'danger'} className="flex-1" onClick={() => void run()} loading={busy} disabled={action === 'delete-account' && password.length === 0}>
          {copy.confirm}
        </Button>
      </div>
    </div>
  );
}
