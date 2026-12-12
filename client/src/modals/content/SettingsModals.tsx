import { t } from '../../lib/i18n';
import { Check, Download, Monitor, Moon, Share, Smartphone, Sun } from 'lucide-react';
import { useInstall } from '../../lib/install';
import { usePrefs, type LibrarySort } from '../../stores/prefs';
import { usePlayer } from '../../stores/player';
import { toast } from '../../stores/toast';
import { useTheme, type ThemeChoice } from '../../theme';
import { Button } from '../../ui/Button';
import { Switch } from '../../ui/shadcn/switch';
import { ModalBody, ModalHeader } from '../ModalRoute';
import { MenuRow } from '../parts';
import { useModals } from '../useModals';
import { networkLevel, networkProfile, subscribeNetwork } from '../../lib/network';
import { useSyncExternalStore } from 'react';

const tick = <Check size={22} className="text-accent-text" aria-hidden />;

export function ThemeModal() {
  const { close } = useModals();
  const choice = useTheme((s) => s.choice);
  const setChoice = useTheme((s) => s.setChoice);
  const autoplay = usePlayer((s) => s.autoplay);
  const setAutoplay = usePlayer((s) => s.setAutoplay);
  const options: { value: ThemeChoice; label: string; hint: string; icon: typeof Sun }[] = [
    { value: 'system', label: t("Match my device"), hint: t("Light or dark, whichever your device is using"), icon: Monitor },
    { value: 'light', label: t("Light"), hint: t("Easy in daylight"), icon: Sun },
    { value: 'dark', label: t("Dark"), hint: t("Easy at night"), icon: Moon },
  ];
  return (
    <>
      <ModalHeader title={t("Appearance")} onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label={t("Appearance")} className="px-1">
          {options.map((option) => (
            <MenuRow key={option.value} role="radio" checked={choice === option.value} icon={option.icon} label={option.label} hint={option.hint} trailing={choice === option.value ? tick : undefined} onClick={() => setChoice(option.value)} />
          ))}
        </div>
        <p className="px-4 pb-1 pt-5 text-[11px] font-bold uppercase tracking-[0.13em] text-ink-2">{t('Playback')}</p>
        <div className="mx-1 flex min-h-16 items-center gap-3 rounded-lg px-3">
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-medium">{t('Autoplay')}</p>
            <p className="text-[13px] leading-snug text-ink-1">{t('When the queue ends, keep playing similar music.')}</p>
          </div>
          <Switch checked={autoplay} onCheckedChange={setAutoplay} label={t('Autoplay')} />
        </div>
      </ModalBody>
    </>
  );
}

const RATES = [0.75, 1, 1.25, 1.5, 2];

export function SpeedModal() {
  const { close } = useModals();
  const rate = usePlayer((s) => s.rate);
  const setRate = usePlayer((s) => s.setRate);
  return (
    <>
      <ModalHeader title={t("Playback speed")} onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label={t("Playback speed")} className="px-1">
          {RATES.map((value) => (
            <MenuRow key={value} role="radio" checked={rate === value} label={value === 1 ? t("Normal") : `${value}×`} trailing={rate === value ? tick : undefined} onClick={() => { setRate(value); close(); }} />
          ))}
        </div>
      </ModalBody>
    </>
  );
}

export function SortModal() {
  const { close } = useModals();
  const sort = usePrefs((s) => s.librarySort);
  const setSort = usePrefs((s) => s.setLibrarySort);
  const options: { value: LibrarySort; label: string }[] = [
    { value: 'recent', label: t("Recently added") },
    { value: 'title', label: t("Title") },
    { value: 'artist', label: t("Artist") },
  ];
  return (
    <>
      <ModalHeader title={t("Sort by")} onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label={t("Sort by")} className="px-1">
          {options.map((option) => (
            <MenuRow key={option.value} role="radio" checked={sort === option.value} label={option.label} trailing={sort === option.value ? tick : undefined} onClick={() => { setSort(option.value); close(); }} />
          ))}
        </div>
      </ModalBody>
    </>
  );
}

/**
 * The audio rung: whether the app may ask the server for the high quality copy.
 *
 * The default is on, and "on" still means "when the connection can carry it" — the
 * switch is there for data caps, not to force a stutter. A slow link always gets the
 * low copy whatever this says, and the note under the switch says so.
 */
export function QualityModal() {
  const { close } = useModals();
  const high = usePrefs((s) => s.highQuality);
  const setHigh = usePrefs((s) => s.setHighQuality);
  const pingVisible = usePrefs((s) => s.pingVisible);
  const setPingVisible = usePrefs((s) => s.setPingVisible);
  const level = useSyncExternalStore(subscribeNetwork, networkLevel, () => 'fast' as const);
  const rung = networkProfile(level).highQualityAudio && high ? t('High') : t('Low');
  return (
    <>
      <ModalHeader title={t('Audio quality')} onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label={t('Audio quality')} className="px-1">
          <MenuRow role="radio" checked={high} label={t('High when the connection allows')} trailing={high ? tick : undefined} onClick={() => { setHigh(true); close(); }} />
          <MenuRow role="radio" checked={!high} label={t('Always save data')} trailing={!high ? tick : undefined} onClick={() => { setHigh(false); close(); }} />
        </div>
        <p className="px-1 pb-2 pt-1 text-[13px] leading-snug text-ink-2">
          {t('Playing now at {v0} quality. A weak connection always gets the smaller copy.', { v0: rung })}
        </p>
        <div className="mt-1 border-t border-line px-1 pt-3">
          <div className="flex items-center gap-4 py-1">
            <span className="min-w-0 flex-1">
              <span className="block text-[16px] font-medium">{t('Connection indicator')}</span>
              <span className="block text-[13px] leading-snug text-ink-2">{t('Show the live server ping next to the player.')}</span>
            </span>
            <Switch checked={pingVisible} onCheckedChange={setPingVisible} label={t('Connection indicator')} />
          </div>
        </div>
      </ModalBody>
    </>
  );
}

export function InstallModal() {
  const { close } = useModals();
  const install = useInstall();
  return (
    <>
      <ModalHeader title={t("Install KYUM")} onClose={close} />
      <ModalBody>
        <div className="flex items-start gap-4 rounded-xl bg-surface-2 p-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-accent-ink">
            <Smartphone size={22} aria-hidden />
          </span>
          <p className="text-[15px] leading-relaxed text-ink-1">{t("Install it and KYUM opens like any app, full screen, with controls on your lock screen. It also starts faster and keeps working when the connection drops.")}</p>
        </div>
        <div className="mt-5">
          {install.installed ? (
            <p role="status" className="rounded-lg bg-surface-2 px-4 py-3 text-[15px]">{t("KYUM is already installed on this device.")}</p>
          ) : install.canPrompt ? (
            <Button
              variant="primary"
              block
              icon={<Download size={20} aria-hidden />}
              onClick={async () => {
                const outcome = await install.prompt();
                if (outcome === 'accepted') toast.success(t("Installed"));
                close();
              }}
            >
              {t("Install app")}</Button>
          ) : install.ios ? (
            <ol className="space-y-3 text-[15px] leading-relaxed">
              <li className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 text-[14px] font-bold">1</span><span>{t("Tap the")}{' '}<Share size={16} className="mx-0.5 inline align-text-bottom" aria-label={t("Share")} /> {' '}{t("Share button in Safari.")}</span></li>
              <li className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 text-[14px] font-bold">2</span><span>{t("Choose")}{' '}<strong>{t("Add to Home Screen")}</strong>.</span></li>
              <li className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 text-[14px] font-bold">3</span><span>{t("Tap")}{' '}<strong>{t("Add")}</strong>.</span></li>
            </ol>
          ) : (
            <p className="text-[15px] leading-relaxed text-ink-1">{t("Open your browser's menu and choose")}{' '}<strong>{t("Install app")}</strong> {' '}{t("or")}{' '}<strong>{t("Add to Home screen")}</strong>.</p>
          )}
        </div>
      </ModalBody>
    </>
  );
}
