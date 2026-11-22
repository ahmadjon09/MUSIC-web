import { t } from '../lib/i18n';
import { CloudOff, Music2, RefreshCw, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { TROUBLE_COPY, troubleOf, type Trouble } from '../lib/query';
import { Button } from './Button';

const ICONS: Record<Trouble, LucideIcon> = { offline: CloudOff, busy: TriangleAlert, waking: RefreshCw, missing: Music2, generic: TriangleAlert };

/** Something has nothing to show yet: a designed blank, never an empty void. */
export function EmptyState({ icon: Icon = Music2, title, body, action }: { icon?: LucideIcon; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-14 text-center">
      <span className="mb-4 grid size-16 place-items-center rounded-full bg-surface-2 text-ink-2">
        <Icon size={28} aria-hidden />
      </span>
      <h2 className="text-[19px] font-semibold">{title}</h2>
      {body && <p className="mt-1.5 text-[15px] leading-relaxed text-ink-1">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/**
 * A failure, in plain words. The error itself is only used to choose the sentence
 * (offline, busy, waking up, missing): its text is never shown.
 */
export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const trouble = troubleOf(error);
  const copy = TROUBLE_COPY[trouble];
  const Icon = ICONS[trouble];
  if (compact) {
    return (
      <div role="alert" className="flex items-center gap-3 rounded-lg bg-surface-2 px-4 py-3 text-[14px]">
        <Icon size={20} className="shrink-0 text-ink-2" aria-hidden />
        <span className="min-w-0 flex-1 text-ink-1">{t(copy.title)}. {t(copy.body)}</span>
        {onRetry && (
          <Button variant="ghost" onClick={onRetry} className="px-3">
            {t("Retry")}</Button>
        )}
      </div>
    );
  }
  return (
    <div role="alert">
      <EmptyState
        icon={Icon}
        title={t(copy.title)}
        body={t(copy.body)}
        action={
          onRetry && trouble !== 'missing' ? (
            <Button variant="secondary" onClick={onRetry} icon={<RefreshCw size={18} aria-hidden />}>
              {t("Try again")}</Button>
          ) : undefined
        }
      />
    </div>
  );
}
