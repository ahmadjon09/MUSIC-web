import { Check, Download, Monitor, Moon, Share, Smartphone, Sun } from 'lucide-react';
import { useInstall } from '../../lib/install';
import { usePrefs, type LibrarySort } from '../../stores/prefs';
import { usePlayer } from '../../stores/player';
import { toast } from '../../stores/toast';
import { useTheme, type ThemeChoice } from '../../theme';
import { Button } from '../../ui/Button';
import { ModalBody, ModalHeader } from '../ModalRoute';
import { MenuRow } from '../parts';
import { useModals } from '../useModals';

const tick = <Check size={22} className="text-accent-text" aria-hidden />;

export function ThemeModal() {
  const { close } = useModals();
  const choice = useTheme((s) => s.choice);
  const setChoice = useTheme((s) => s.setChoice);
  const options: { value: ThemeChoice; label: string; hint: string; icon: typeof Sun }[] = [
    { value: 'system', label: 'Match my device', hint: 'Light or dark, whichever your device is using', icon: Monitor },
    { value: 'light', label: 'Light', hint: 'Easy in daylight', icon: Sun },
    { value: 'dark', label: 'Dark', hint: 'Easy at night', icon: Moon },
  ];
  return (
    <>
      <ModalHeader title="Appearance" onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label="Appearance" className="px-1">
          {options.map((option) => (
            <MenuRow key={option.value} role="radio" checked={choice === option.value} icon={option.icon} label={option.label} hint={option.hint} trailing={choice === option.value ? tick : undefined} onClick={() => setChoice(option.value)} />
          ))}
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
      <ModalHeader title="Playback speed" onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label="Playback speed" className="px-1">
          {RATES.map((value) => (
            <MenuRow key={value} role="radio" checked={rate === value} label={value === 1 ? 'Normal' : `${value}×`} trailing={rate === value ? tick : undefined} onClick={() => { setRate(value); close(); }} />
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
    { value: 'recent', label: 'Recently added' },
    { value: 'title', label: 'Title' },
    { value: 'artist', label: 'Artist' },
  ];
  return (
    <>
      <ModalHeader title="Sort by" onClose={close} />
      <ModalBody className="px-2">
        <div role="radiogroup" aria-label="Sort by" className="px-1">
          {options.map((option) => (
            <MenuRow key={option.value} role="radio" checked={sort === option.value} label={option.label} trailing={sort === option.value ? tick : undefined} onClick={() => { setSort(option.value); close(); }} />
          ))}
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
      <ModalHeader title="Install Auralis" onClose={close} />
      <ModalBody>
        <div className="flex items-start gap-4 rounded-xl bg-surface-2 p-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-accent-ink">
            <Smartphone size={22} aria-hidden />
          </span>
          <p className="text-[15px] leading-relaxed text-ink-1">Install it and Auralis opens like any app, full screen, with controls on your lock screen. Your saved library stays available offline; streaming requires a connection.</p>
        </div>
        <div className="mt-5">
          {install.installed ? (
            <p role="status" className="rounded-lg bg-surface-2 px-4 py-3 text-[15px]">Auralis is already installed on this device.</p>
          ) : install.canPrompt ? (
            <Button
              variant="primary"
              block
              icon={<Download size={20} aria-hidden />}
              onClick={async () => {
                try {
                  const outcome = await install.prompt();
                  if (outcome === 'accepted') toast.success('Install requested');
                  if (outcome !== 'unavailable') close();
                } catch {
                  toast.error('Could not open the install prompt. Use your browser menu instead.');
                }
              }}
            >
              Install app
            </Button>
          ) : install.ios ? (
            <ol className="space-y-3 text-[15px] leading-relaxed">
              <li className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 text-[14px] font-bold">1</span><span>Tap the <Share size={16} className="mx-0.5 inline align-text-bottom" aria-label="Share" /> Share button in Safari.</span></li>
              <li className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 text-[14px] font-bold">2</span><span>Choose <strong>Add to Home Screen</strong>.</span></li>
              <li className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 text-[14px] font-bold">3</span><span>Tap <strong>Add</strong>.</span></li>
            </ol>
          ) : (
            <p className="text-[15px] leading-relaxed text-ink-1">Open your browser&apos;s menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</p>
          )}
        </div>
      </ModalBody>
    </>
  );
}
