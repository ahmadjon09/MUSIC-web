import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface TabOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  count?: number;
}

/**
 * A segmented, keyboard-friendly tab list. The panel is rendered by the parent, so the
 * content can stay server-rendered and the tabs do not need a portal or a library.
 */
export function Tabs<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly TabOption<T>[];
  label: string;
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, Home: 0, End: options.length - 1 };
    const step = keys[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + step + options.length) % options.length;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[next]?.focus();
    onChange(options[next]!.value);
  };
  return (
    <div ref={list} role="tablist" aria-label={label} className={cn('hscroll gap-1 rounded-xl bg-surface-2 p-1', className)}>
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              'inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-2.5 text-[13px] font-semibold transition-[background-color,color,box-shadow] sm:px-3.5 sm:text-[13.5px]',
              active ? 'bg-surface-1 text-ink-0 shadow-1' : 'text-ink-1 hover:text-ink-0',
            )}
          >
            {option.icon && <span className="hidden sm:inline-flex">{option.icon}</span>}
            <span>{option.label}</span>
            {option.count !== undefined && (
              <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums', active ? 'bg-accent-soft text-accent-text' : 'bg-surface-3 text-ink-2')}>
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
