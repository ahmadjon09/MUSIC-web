import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { displayNameFromEmail, initialsOf, isEmail, MAX_PASSWORD, MIN_PASSWORD } from '../../lib/account';
import { AccountFormError, useAccount } from '../../stores/account';
import { toast } from '../../stores/toast';
import { Button, IconButton } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { ModalHeader } from '../ModalRoute';
import { useModals } from '../useModals';
import type { ModalContentProps } from '../registry';

interface Problem {
  field?: 'email' | 'password';
  message: string;
}

/**
 * Sign in or create an account. Only an email and a password are asked for: no name
 * (it is taken from the email), no avatar (one is generated), no code to confirm.
 */
export default function AuthModal({ args }: ModalContentProps) {
  const mode = args[0] === 'register' ? 'register' : 'login';
  const { close, replaceTop } = useModals();
  const busy = useAccount((state) => state.status === 'busy');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const validEmail = isEmail(email);
  const name = displayNameFromEmail(email);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!validEmail) return setProblem({ field: 'email', message: 'Enter a valid email address.' });
    if (mode === 'register' && password.length < MIN_PASSWORD) return setProblem({ field: 'password', message: `Use at least ${MIN_PASSWORD} characters.` });
    if (password.length === 0) return setProblem({ field: 'password', message: 'Enter your password.' });
    setProblem(null);
    try {
      const { register, login } = useAccount.getState();
      await (mode === 'register' ? register : login)(email, password);
      toast.success(mode === 'register' ? `Welcome, ${name}` : `Welcome back, ${name}`);
      close();
    } catch (error) {
      const failure = error instanceof AccountFormError ? error : new AccountFormError("We couldn't do that right now. Try again in a moment.");
      const field = failure.field === 'email' || failure.field === 'password' ? failure.field : undefined;
      setProblem({ field, message: failure.message });
    }
  };

  const other = mode === 'register' ? 'login' : 'register';

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      <ModalHeader title={mode === 'register' ? 'Create your account' : 'Sign in'} onClose={close} />
      <div className="scroller min-h-0 flex-1 px-5 pb-5 pt-1">
        <p className="mb-4 text-[14px] leading-relaxed text-ink-1">
          {mode === 'register'
            ? 'An email and a password is all it takes. No verification step: you are in straight away.'
            : 'Welcome back. Your likes, history and recommendations follow you to every device.'}
        </p>

        <Field
          label="Email"
          type="email"
          inputMode="email"
          autoComplete={mode === 'register' ? 'email' : 'username'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={problem?.field === 'email' ? problem.message : null}
          data-autofocus
          hint={
            validEmail && mode === 'register' ? (
              <span className="flex items-center gap-2">
                <span aria-hidden className="grid size-5 place-items-center rounded-full bg-accent text-[10px] font-bold text-accent-ink">
                  {initialsOf(name)}
                </span>
                You&apos;ll appear as <strong className="font-semibold text-ink-1">{name}</strong>
              </span>
            ) : undefined
          }
        />

        <Field
          className="mt-4"
          label="Password"
          type={reveal ? 'text' : 'password'}
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          enterKeyHint="go"
          maxLength={MAX_PASSWORD}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={problem?.field === 'password' ? problem.message : null}
          hint={mode === 'register' ? `At least ${MIN_PASSWORD} characters.` : undefined}
          trailing={
            <IconButton label={reveal ? 'Hide password' : 'Show password'} pressed={reveal} onClick={() => setReveal((v) => !v)}>
              {reveal ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
            </IconButton>
          }
        />

        {problem && !problem.field && (
          <p role="alert" className="mt-4 rounded-lg bg-surface-2 px-3 py-2.5 text-[14px] leading-snug text-danger">
            {problem.message}
          </p>
        )}

        <Button type="submit" variant="primary" block loading={busy} className="mt-6">
          {mode === 'register' ? 'Create account' : 'Sign in'}
        </Button>

        <p className="mt-4 text-center text-[14px] text-ink-1">
          {mode === 'register' ? 'Already have an account?' : 'New to Auralis?'}{' '}
          <button type="button" onClick={() => replaceTop('auth', other)} className="inline-flex min-h-11 items-center px-1 font-semibold text-accent-text hover:underline">
            {mode === 'register' ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </div>
    </form>
  );
}
