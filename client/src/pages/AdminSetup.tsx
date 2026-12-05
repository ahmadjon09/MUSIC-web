import { useState, type FormEvent } from 'react';
import { apiPost, ApiError } from '../lib/api';
import { t } from '../lib/i18n';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { PageHeader, usePageTitle } from '../ui/Page';

export default function AdminSetup() {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  usePageTitle(t('Initial admin setup'), { noindex: true });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || token.length < 32) return;
    setBusy(true);
    setError('');
    try {
      await apiPost<{ ok: boolean }>('/api/v1/admin/bootstrap', { token });
      setToken('');
      setDone(true);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.code === 'rate_limited'
        ? t('Slow down a moment.')
        : t('The setup key is wrong or setup has already been closed.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title={t('Initial admin setup')} />
      <section className="mx-4 max-w-xl rounded-2xl bg-surface-1 p-5 shadow-1">
        {done ? (
          <div role="status" className="space-y-3">
            <p className="font-semibold text-ok">{t('Admin access is ready.')}</p>
            <p className="text-sm text-ink-1">{t('Remove the setup key from the API Space settings, then sign out and sign in again.')}</p>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-sm leading-relaxed text-ink-1">{t('Use the one-time key configured in the API Space secret settings. It only works before an administrator exists.')}</p>
            <Field
              label={t('One-time setup key')}
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              minLength={32}
              maxLength={256}
              required
              value={token}
              onChange={(event) => setToken(event.target.value)}
              error={error || undefined}
            />
            <Button type="submit" variant="primary" block loading={busy} disabled={token.length < 32}>
              {t('Enable admin access')}
            </Button>
          </form>
        )}
      </section>
    </div>
  );
}
