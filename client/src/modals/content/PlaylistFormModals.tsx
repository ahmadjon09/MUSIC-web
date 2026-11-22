import { t } from '../../lib/i18n';
import { useState, type FormEvent } from 'react';
import { useLibrary } from '../../stores/library';
import { toast } from '../../stores/toast';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Spinner } from '../../ui/Spinner';
import { ModalHeader } from '../ModalRoute';
import { useKnownTrack } from '../parts';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

function NameForm({ title, initial, submit, onClose, busy }: { title: string; initial: string; submit: (name: string) => void; onClose: () => void; busy?: boolean }) {
  const [name, setName] = useState(initial);
  const clean = name.trim();
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (clean) submit(clean);
  };
  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <ModalHeader title={title} onClose={onClose} />
      <div className="px-5 pb-5 pt-1">
        <Field label={t("Name")} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" enterKeyHint="done" data-autofocus placeholder={t("My playlist")} />
        <div className="mt-5 flex gap-3">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            {t("Cancel")}</Button>
          <Button type="submit" variant="primary" className="flex-1" disabled={!clean} loading={busy}>
            {t("Save")}</Button>
        </div>
      </div>
    </form>
  );
}

/** Make a playlist, optionally with the track it was opened from already in it. */
export function NewPlaylistModal({ args }: ModalContentProps) {
  const { close } = useModals();
  const { track, loading } = useKnownTrack(args[0]);
  if (args[0] && loading) return <div className="grid flex-1 place-items-center p-10"><Spinner /></div>;
  return (
    <NameForm
      title={t("New playlist")}
      initial=""
      onClose={close}
      submit={(name) => {
        const playlist = useLibrary.getState().createPlaylist(name, track);
        toast.success(track ? t("Created {v0} with this track", { v0: playlist.name }) : t("Created {v0}", { v0: playlist.name }));
        close();
      }}
    />
  );
}

export function RenameModal({ args }: ModalContentProps) {
  const { close } = useModals();
  const playlist = useLibrary((state) => state.playlists.find((p) => p.id === args[0]));
  if (!playlist) {
    return (
      <div className="p-6 text-center">
        <p className="text-[16px]">{t("That playlist is gone.")}</p>
        <Button className="mt-4" onClick={close}>
          {t("Close")}</Button>
      </div>
    );
  }
  return (
    <NameForm
      title={t("Rename playlist")}
      initial={playlist.name}
      onClose={close}
      submit={(name) => {
        useLibrary.getState().renamePlaylist(playlist.id, name);
        toast.success(t("Renamed"));
        close();
      }}
    />
  );
}
