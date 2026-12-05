import { cn } from '../../lib/cn';

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

/**
 * shadcn-style switch, hand-built for this app: a real `role="switch"` button with a
 * 44px target, the app's focus ring, and a thumb that moves with a transform. No
 * headless library, no layout jump, and it works before hydration because it is just a
 * button.
 */
export function Switch({ checked, onCheckedChange, label, disabled, className }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn('tap shrink-0 rounded-full transition-opacity disabled:opacity-50', className)}
    >
      <span
        aria-hidden
        className={cn(
          'relative block h-6 w-11 rounded-full transition-colors duration-200',
          checked ? 'bg-accent' : 'bg-surface-4',
        )}
      >
        <span
          className={cn(
            'absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-1 transition-transform duration-200',
            checked && 'translate-x-5',
          )}
        />
      </span>
    </button>
  );
}
