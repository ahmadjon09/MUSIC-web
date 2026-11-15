import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string | null;
  hint?: ReactNode;
  /** A control that sits inside the field on the right (show / hide password). */
  trailing?: ReactNode;
}

/**
 * A labelled input. The label is always visible (not a placeholder that vanishes), the
 * error is tied to the input for screen readers, and the field is 48px tall so it is
 * easy to hit. Font size is 16px: anything smaller makes iOS zoom the page on focus.
 */
export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field({ label, error, hint, trailing, className, id, ...rest }, ref) {
  const auto = useId();
  const inputId = id ?? auto;
  const noteId = `${inputId}-note`;
  return (
    <div className={className}>
      <label htmlFor={inputId} className="mb-1.5 block text-[14px] font-medium text-ink-1">
        {label}
      </label>
      <div className="relative">
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? noteId : undefined}
          className={cn(
            'h-12 w-full rounded-lg border bg-surface-2 px-4 text-[16px] text-ink-0 placeholder:text-ink-2',
            'transition-colors focus:border-accent focus:outline-none focus-visible:outline-none focus:ring-2 focus:ring-accent/40',
            error ? 'border-danger' : 'border-line-strong',
            Boolean(trailing) && 'pr-12',
          )}
          {...rest}
        />
        {trailing && <div className="absolute inset-y-0 right-0 grid place-items-center">{trailing}</div>}
      </div>
      {(error || hint) && (
        <p id={noteId} role={error ? 'alert' : undefined} className={cn('mt-1.5 text-[13px] leading-snug', error ? 'text-danger' : 'text-ink-2')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
});
