import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { isEmail, MAX_PASSWORD, MIN_PASSWORD } from '../../lib/account';
import { t, useLocale } from '../../lib/i18n';
import { AccountFormError, useAccount } from '../../stores/account';
import { toast } from '../../stores/toast';
import { Button, IconButton } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { ModalHeader } from '../ModalRoute';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

export default function AuthModal({ args }: ModalContentProps) {
  useLocale((s) => s.language);
  const mode = args[0] === 'register' ? 'register' : 'login';
  const { close, replaceTop } = useModals();
  const busy = useAccount((s) => s.status === 'busy');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [step, setStep] = useState(0);
  const [accepted, setAccepted] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [problem, setProblem] = useState('');
  const registering = mode === 'register';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setProblem('');
    if (!isEmail(email)) return setProblem(t('Enter a valid email address.'));
    if (!password || (registering && password.length < MIN_PASSWORD)) return setProblem(t('Use at least {count} characters.', { count: MIN_PASSWORD }));
    if (registering && !name.trim()) return setProblem(t('Enter your display name.'));
    if (registering && step === 0) { setStep(1); return; }
    if (registering && !accepted) return setProblem(t('Accept the Terms of Service and Privacy Policy.'));
    try {
      const account = useAccount.getState();
      if (registering) await account.register(email, password, name.trim(), accepted);
      else await account.login(email, password);
      toast.success(t('Welcome to Auralis'));
      close();
    } catch (error) {
      setProblem(t(error instanceof AccountFormError ? error.message : t("That didn’t work. Try again.")));
    }
  }
  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      <ModalHeader title={t(registering ? t("Create your account") : t("Sign in"))} onClose={close} />
      <div className="scroller min-h-0 flex-1 space-y-4 px-5 pb-5 pt-1">
        {registering && <p className="text-sm text-ink-2">{t('Step {current} of {total}', { current: step + 1, total: 2 })}</p>}
        {(!registering || step === 0) ? <>
          {registering && <Field label={t('Full name / Display name')} autoComplete="name" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} required />}
          <Field label={t('Email')} type="email" inputMode="email" autoComplete={registering ? 'email' : 'username'} autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Field label={t('Password')} type={reveal ? 'text' : 'password'} autoComplete={registering ? 'new-password' : 'current-password'} maxLength={MAX_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} required trailing={<IconButton label={t(reveal ? t("Hide password") : t("Show password"))} onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={20} /> : <Eye size={20} />}</IconButton>} />
        </> : <>
          <p>{t('Review the terms before creating your account.')}</p>
          <div className="flex flex-wrap gap-4 text-accent-text underline">
            <Link to="/terms" target="_blank" rel="noopener">{t('Terms of Service')}</Link>
            <Link to="/privacy" target="_blank" rel="noopener">{t('Privacy Policy')}</Link>
          </div>
          <label className="flex min-h-12 cursor-pointer items-center gap-3"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="size-5 shrink-0" />{t('I accept the Terms of Service and Privacy Policy.')}</label>
          <Button onClick={() => setStep(0)} disabled={busy}>{t('Back')}</Button>
        </>}
        {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
        <Button type="submit" variant="primary" block loading={busy} disabled={registering && step === 1 && !accepted}>{t(registering ? step === 0 ? t("Continue") : t("Create account") : t("Sign in"))}</Button>
        <Button block onClick={() => { setStep(0); setProblem(''); setAccepted(false); replaceTop('auth', registering ? 'login' : 'register'); }}>{t(registering ? t("Already have an account?") : t("Create an account"))}</Button>
      </div>
    </form>
  );
}
