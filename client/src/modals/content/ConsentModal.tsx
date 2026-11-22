import { acceptGuestTerms } from '../../lib/consent';
import { Link } from 'react-router';
import { t, useLocale } from '../../lib/i18n';
import { Button } from '../../ui/Button';
import { useModals } from '../useModals';

export default function ConsentModal() {
  useLocale((s) => s.language);
  const { close } = useModals();
  return <div className="space-y-5 p-6">
    <h2 className="text-xl font-bold">{t('Welcome to Auralis')}</h2>
    <p className="text-ink-1">{t('Please review our terms and privacy policy before continuing.')}</p>
    <div className="flex flex-wrap gap-4 text-accent-text underline"><Link to="/terms" target="_blank" rel="noopener">{t('Terms of Service')}</Link><Link to="/privacy" target="_blank" rel="noopener">{t('Privacy Policy')}</Link></div>
    <Button variant="primary" block onClick={() => { acceptGuestTerms(); close(); }}>{t('Accept Terms & Continue')}</Button>
  </div>;
}
