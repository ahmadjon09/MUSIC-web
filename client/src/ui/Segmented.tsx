import { t } from '../lib/i18n';
import { useRef, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';

interface Option<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/**
 * Tabs as a single rounded control. Arrow keys move between them (the whole group is one
 * tab stop), every segment is at least 44px tall, and the active one is stated for
 * screen readers, not only by colour.
 */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: readonly Option<T>[]; value: T; onChange: (value: T) => void; label: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next]!.value);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="flex max-w-full overflow-x-auto rounded-full bg-surface-2 p-1 [scrollbar-width:none] sm:inline-flex">
      {options.map((option, i) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => void (refs.current[i] = el)}
            role="tab"
            type="button"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => move(event, i)}
            className={cn(
              // flex-auto: each tab is as wide as its label and shares what is left. (flex-1 with truncate
              // collapsed the control to its minimum and cut "Playlists" to "Playl…" with room to spare.)
              'min-h-11 min-w-[72px] flex-auto whitespace-nowrap rounded-full px-4 text-[14px] font-semibold transition-colors',
              active ? 'bg-accent text-accent-ink' : 'text-ink-1 hover:text-ink-0',
            )}
          >
            {t(option.label)}
            {option.count !== undefined && option.count > 0 && <span className={cn('ml-1.5 tabular-nums', active ? 'opacity-80' : 'text-ink-2')}>{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
