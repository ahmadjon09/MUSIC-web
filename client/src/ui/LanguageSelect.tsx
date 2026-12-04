import { ChevronDown, Languages } from 'lucide-react';
import { useLocale, t } from '../lib/i18n';
import { useModals } from '../modals/useModals';

export const languageLabels = { uz: 'O‘zbekcha', ru: 'Русский', en: 'English' };

/** The language picker uses the shared URL-backed dialog, not a browser select. */
export function LanguageSelect() {
  const language = useLocale((s) => s.language);
  const { open, stack } = useModals();
  return <button type="button" data-testid="language-picker" aria-haspopup="dialog" aria-expanded={stack.some((entry) => entry.kind === 'language')} onClick={() => open('language')} className="inline-flex min-h-12 min-w-40 items-center gap-3 rounded-xl border border-line-strong bg-surface-2 px-4 text-sm font-semibold transition-colors hover:border-accent hover:bg-surface-3">
    <Languages size={18} className="text-accent-text" aria-hidden />
    <span className="flex-1 text-left">{languageLabels[language]}</span>
    {/* The name of the button has to begin with the text it shows, so a
        voice-control user can say what they can see. */}
    <span className="sr-only">{t('Choose language')}</span>
    <ChevronDown size={16} className="text-ink-2" aria-hidden />
  </button>;
}
