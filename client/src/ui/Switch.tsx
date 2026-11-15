import { cn } from '../lib/cn';

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative grid h-11 w-14 shrink-0 place-items-center"
    >
      <span className={cn('block h-7 w-12 rounded-full transition-colors duration-200', checked ? 'bg-accent' : 'bg-surface-4')} />
      <span
        className={cn('absolute left-[5px] top-1/2 size-6 -translate-y-1/2 rounded-full bg-white shadow-1 transition-transform duration-200', checked && 'translate-x-5')}
      />
    </button>
  );
}
