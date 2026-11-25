import { t } from '../lib/i18n';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { cn } from '../lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  loading?: boolean;
  icon?: ReactNode;
  block?: boolean;
  pressed?: boolean;
}

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-105 active:brightness-95',
  secondary: 'bg-surface-3 text-ink-0 hover:bg-surface-4',
  ghost: 'text-ink-0 hover:bg-surface-2',
  danger: 'bg-danger text-bg hover:brightness-105',
};

export function buttonClasses({ variant = 'secondary', block = false, className }: { variant?: Variant; block?: boolean; className?: string } = {}): string {
  return cn(
    'inline-flex min-h-11 select-none items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold',
    'transition-[background-color,filter,transform] duration-150 active:scale-[0.98]',
    'disabled:opacity-50 disabled:active:scale-100',
    block && 'w-full',
    VARIANTS[variant],
    className,
  );
}

/** A 44px-tall button: the minimum comfortable touch target, not a visual preference. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', loading = false, icon, block = false, pressed, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-pressed={pressed}
      className={buttonClasses({ variant, block, className: cn(pressed && 'bg-accent-soft text-accent-text', className) })}
      {...rest}
    >
      {loading ? <LoaderCircle size={18} className="animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Required: an icon alone says nothing to a screen reader. */
  label: string;
  tone?: 'plain' | 'solid' | 'accent';
  pressed?: boolean;
}

/** A 44×44 hit area around a smaller glyph. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, tone = 'plain', pressed, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={t(label)}
      aria-pressed={pressed}
      title={t(label)}
      className={cn(
        'inline-grid size-11 shrink-0 select-none place-items-center rounded-full',
        'transition-[background-color,color,transform] duration-150 active:scale-90 disabled:opacity-40',
        tone === 'plain' && 'text-ink-1 hover:bg-surface-2 hover:text-ink-0',
        tone === 'solid' && 'bg-surface-3 text-ink-0 hover:bg-surface-4',
        tone === 'accent' && 'bg-accent text-accent-ink hover:brightness-105',
        pressed && 'bg-accent-soft text-accent-text hover:bg-accent-soft',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});
