import { t } from '../../lib/i18n';
import { Check, ImagePlus, RefreshCw, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  cleanDisplayName,
  isValidDisplayName,
  MAX_DISPLAY_NAME,
  randomAvatarSeed,
  seedFromAvatarUrl,
} from '../../lib/account';
import { startCrop } from '../../features/cropSession';
import { ACCEPTED_PHOTO_TYPES, fileName, photoProblem } from '../../features/photoPicker';
import { avatarUrlForSeed } from '../../lib/api';
import { cn } from '../../lib/cn';
import { AccountFormError, useAccount } from '../../stores/account';
import { toast } from '../../stores/toast';
import { Avatar } from '../../ui/Avatar';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { ModalBody, ModalHeader } from '../ModalRoute';
import type { ModalContentProps } from '../registry';
import { useModals } from '../useModals';

interface Problem {
  field?: 'display_name' | 'avatar_seed' | 'photo';
  message: string;
}

const OPTION_COUNT = 4;

function generateChoices(count: number): string[] {
  return Array.from({ length: count }, () => randomAvatarSeed());
}

/**
 * Edit the signed-in listener's display name and generated avatar look.
 * Presented as a bottom sheet on phones (lifted cleanly above the keyboard)
 * and a centred dialog on larger screens.
 */
export default function EditProfileModal(_props: ModalContentProps) {
  const { close, open, replaceTop } = useModals();
  const user = useAccount((s) => s.user);
  const currentSeed = useMemo(() => seedFromAvatarUrl(user?.avatar_url), [user?.avatar_url]);

  const [name, setName] = useState(user?.display_name ?? '');
  const [selectedSeed, setSelectedSeed] = useState<string | null>(null);
  const [choices, setChoices] = useState<string[]>(() => generateChoices(OPTION_COUNT));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [removingPhoto, setRemovingPhoto] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);

  if (!user) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ModalHeader title={t("Edit profile")} onClose={close} />
        <div className="px-5 pb-6 pt-2 text-center">
          <p className="text-[15px] text-ink-1">{t("Sign in to edit your display name and avatar.")}</p>
          <div className="mt-5 flex gap-3">
            <Button variant="secondary" className="flex-1" onClick={close}>
              {t("Close")}</Button>
            <Button variant="primary" className="flex-1" onClick={() => replaceTop('auth', 'login')}>
              {t("Sign in")}</Button>
          </div>
        </div>
      </div>
    );
  }

  const clean = cleanDisplayName(name);
  const validName = isValidDisplayName(name);
  const nameChanged = clean !== user.display_name;
  const seedChanged = selectedSeed !== null && selectedSeed !== currentSeed;
  const hasChanges = nameChanged || seedChanged;

  const previewUrl = selectedSeed ? avatarUrlForSeed(selectedSeed) : user.avatar_url;
  const previewName = clean || user.display_name;
  const hasPhoto = Boolean(user.has_photo);

  const pickPhoto = (picked: File | undefined) => {
    if (photoInput.current) photoInput.current.value = '';
    if (!picked) return;
    const refused = photoProblem(picked);
    if (refused) {
      setProblem({ field: 'photo', message: refused });
      return;
    }
    setProblem(null);
    // The cropper is a URL-backed overlay; the file waits for it in memory.
    startCrop({
      purpose: 'avatar',
      name: fileName(picked),
      file: picked,
      commit: async (crop) => {
        await useAccount.getState().uploadPhoto(picked, crop);
        toast.success(t("Photo updated"));
        close();
      },
    });
    open('crop', 'avatar');
  };

  const removePhoto = async () => {
    setRemovingPhoto(true);
    setProblem(null);
    try {
      await useAccount.getState().deletePhoto();
      toast.success(t("Back to the generated avatar"));
    } catch (error) {
      const failure = error instanceof AccountFormError ? error : new AccountFormError(t("We couldn't remove the photo right now. Try again in a moment."));
      setProblem({ field: 'photo', message: failure.message });
    } finally {
      setRemovingPhoto(false);
    }
  };

  const shuffleChoices = () => {
    const fresh = generateChoices(OPTION_COUNT);
    setChoices(fresh);
    setSelectedSeed(fresh[0] ?? null);
    setProblem(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!validName) {
      setProblem({ field: 'display_name', message: t("Enter a display name of 1 to {v0} characters.", { v0: MAX_DISPLAY_NAME }) });
      return;
    }
    if (!hasChanges) {
      close();
      return;
    }
    setProblem(null);
    setSaving(true);
    try {
      const patch: { display_name?: string; avatar_seed?: string } = {};
      if (nameChanged) patch.display_name = clean;
      if (seedChanged && selectedSeed) patch.avatar_seed = selectedSeed;
      await useAccount.getState().updateProfile(patch);
      toast.success(t("Profile updated"));
      close();
    } catch (error) {
      const failure = error instanceof AccountFormError ? error : new AccountFormError(t("We couldn't update your profile right now. Try again in a moment."));
      const field = failure.field === 'display_name' || failure.field === 'avatar_seed' ? failure.field : undefined;
      setProblem({ field, message: failure.message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      <ModalHeader title={t("Edit profile")} onClose={close} />
      <ModalBody className="px-5 pb-5 pt-1">
        <div className="flex items-center gap-4 rounded-xl bg-surface-2 p-3.5">
          <Avatar size={64} src={previewUrl} name={previewName} className="shadow-2" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[18px] font-bold leading-tight">{previewName}</p>
            <p className="truncate text-[13px] text-ink-2">{user.email}</p>
          </div>
        </div>

        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[14px] font-medium text-ink-1">{t("Avatar")}</span>
            <button
              type="button"
              onClick={shuffleChoices}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-[13px] font-semibold text-ink-1 transition-colors hover:bg-surface-3 hover:text-ink-0 active:scale-95"
            >
              <RefreshCw size={14} aria-hidden />
              {t("Shuffle")}</button>
          </div>
          <div className="flex items-center gap-2.5 overflow-x-auto py-1" role="group" aria-label={t("Avatar choices")}>
            {currentSeed && (
              <button
                type="button"
                aria-label={t("Keep current avatar")}
                aria-pressed={!seedChanged}
                onClick={() => {
                  setSelectedSeed(null);
                  setProblem(null);
                }}
                className={cn(
                  'relative grid size-12 shrink-0 place-items-center rounded-full transition-transform active:scale-95',
                  !seedChanged ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface-1' : 'opacity-80 hover:opacity-100',
                )}
              >
                <Avatar size={44} src={user.avatar_url} name={previewName} />
                {!seedChanged && (
                  <span aria-hidden className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full bg-accent text-accent-ink shadow-1">
                    <Check size={12} strokeWidth={3} />
                  </span>
                )}
              </button>
            )}
            {choices.map((seed, idx) => {
              const active = selectedSeed === seed;
              return (
                <button
                  key={seed}
                  type="button"
                  aria-label={t("Avatar option {v0}", { v0: idx + 1 })}
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedSeed(seed);
                    setProblem(null);
                  }}
                  className={cn(
                    'relative grid size-12 shrink-0 place-items-center rounded-full transition-transform active:scale-95',
                    active ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface-1' : 'opacity-80 hover:opacity-100',
                  )}
                >
                  <Avatar size={44} src={avatarUrlForSeed(seed)} name={previewName} />
                  {active && (
                    <span aria-hidden className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full bg-accent text-accent-ink shadow-1">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {problem?.field === 'avatar_seed' && (
            <p role="alert" className="mt-1.5 text-[13px] text-danger">
              {problem.message}
            </p>
          )}
        </div>

        <div className="mt-4">
          <span className="mb-2 block text-[14px] font-medium text-ink-1">{t("Your photo")}</span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-w-0 flex-1"
              onClick={() => photoInput.current?.click()}
              icon={<ImagePlus size={18} aria-hidden />}
            >
              {hasPhoto ? t("Replace photo") : t("Upload a photo")}
            </Button>
            {hasPhoto && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => void removePhoto()}
                loading={removingPhoto}
                aria-label={t("Remove photo")}
                className="shrink-0 px-4 text-danger"
              >
                <Trash2 size={18} aria-hidden />
                <span aria-hidden>{t("Remove")}</span>
              </Button>
            )}
          </div>
          <p className="mt-1.5 text-[13px] leading-snug text-ink-2">
            {hasPhoto
              ? t("Your photo is shown instead of the generated avatar. Pick a new one to reframe it.")
              : t("JPEG, PNG or WebP. You can move and zoom it before it is saved.")}
          </p>
          {problem?.field === 'photo' && (
            <p role="alert" className="mt-1.5 text-[13px] leading-snug text-danger">
              {problem.message}
            </p>
          )}
        </div>

        <Field
          className="mt-4"
          label={t("Display name")}
          type="text"
          autoComplete="name"
          enterKeyHint="done"
          maxLength={MAX_DISPLAY_NAME}
          placeholder={t("Your name")}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (problem?.field === 'display_name') setProblem(null);
          }}
          error={problem?.field === 'display_name' ? problem.message : null}
          hint={t("{count}/{max} characters", { count: clean.length, max: MAX_DISPLAY_NAME })}
          data-autofocus
        />

        {problem && !problem.field && (
          <p role="alert" className="mt-4 rounded-lg bg-surface-2 px-3 py-2.5 text-[14px] leading-snug text-danger">
            {problem.message}
          </p>
        )}

        <input
          ref={photoInput}
          type="file"
          accept={ACCEPTED_PHOTO_TYPES}
          data-testid="photo-input"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => pickPhoto(event.target.files?.[0])}
        />

        <div className="mt-5 flex gap-3">
          <Button type="button" variant="secondary" className="flex-1" onClick={close} disabled={saving}>
            {t("Cancel")}</Button>
          <Button type="submit" variant="primary" className="flex-1" disabled={!hasChanges || !validName} loading={saving}>
            {t("Save changes")}</Button>
        </div>
      </ModalBody>
    </form>
  );
}
