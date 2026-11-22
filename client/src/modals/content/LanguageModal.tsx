import { Check } from 'lucide-react';
import { t, useLocale, type Language } from '../../lib/i18n';
import { languageLabels } from '../../ui/LanguageSelect';
import { ModalBody, ModalHeader } from '../ModalRoute';
import { useModals } from '../useModals';

export default function LanguageModal() {
  const language = useLocale((s) => s.language);
  const { close } = useModals();
  return <>
    <ModalHeader title={t('Choose language')} onClose={close} />
    <ModalBody className="space-y-2 px-4 pb-5">
      <div role="radiogroup" aria-label={t('Language')} className="space-y-2" onKeyDown={(event) => {
        const directions: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
        if (!(event.key in directions) && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')];
        const index = options.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + directions[event.key]! + options.length) % options.length;
        options[next]?.focus();
      }}>
        {(Object.entries(languageLabels) as [Language, string][]).map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={value === language} onClick={() => { useLocale.getState().setLanguage(value); close(); }} className={`flex min-h-16 w-full items-center gap-3 rounded-xl border px-4 text-left transition-colors ${value === language ? 'border-accent bg-accent/10' : 'border-line bg-surface-2 hover:bg-surface-3'}`}>
          <span className="grid size-9 place-items-center rounded-lg bg-surface-3 text-xs font-bold uppercase text-ink-2">{value}</span>
          <span className="flex-1 font-semibold" lang={value}>{label}</span>
          {value === language && <Check size={20} className="text-accent-text" aria-hidden />}
        </button>)}
      </div>
    </ModalBody>
  </>;
}
