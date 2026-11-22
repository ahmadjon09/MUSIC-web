import { t } from '../lib/i18n';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { cn } from '../lib/cn';
import { useToasts, type Toast } from '../stores/toast';
import { usePlayer } from '../stores/player';

const ICON = { info: Info, success: CircleCheck, error: CircleAlert } as const;

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useToasts((state) => state.dismiss);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(toast.id), toast.duration);
    return () => clearTimeout(timer);
  }, [toast.id, toast.duration, dismiss]);
  const Icon = ICON[toast.kind];
  return (
    <div
      className="pointer-events-auto flex min-h-12 w-full max-w-md items-center gap-3 rounded-xl bg-surface-4 py-1 pl-4 pr-1 text-[14px] text-ink-0 shadow-3"
      style={{ animation: 'pop-in 0.22s var(--ease-out)' }}
    >
      <Icon size={20} aria-hidden className={cn('shrink-0', toast.kind === 'success' && 'text-ok', toast.kind === 'error' && 'text-danger')} />
      <span className="min-w-0 flex-1 leading-snug">{t(toast.text)}</span>
      {toast.action && (
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-lg px-3 font-semibold text-accent-text hover:bg-surface-3"
          onClick={() => {
            toast.action!.run();
            dismiss(toast.id);
          }}
        >
          {t(toast.action.label)}
        </button>
      )}
    </div>
  );
}

/**
 * Short confirmations ("Added to your likes", with Undo). They sit above the player and
 * the tab bar, are announced politely to screen readers, and are in a portal of their
 * own so they stay readable over a sheet and are not hidden along with the inert page.
 */
export function ToastHost() {
  const toasts = useToasts((state) => state.toasts);
  const playerOn = usePlayer((state) => state.queue.length > 0);
  return createPortal(
    <div
      role="region"
      aria-label={t("Notifications")}
      aria-live="polite"
      data-toasts className="pointer-events-none fixed inset-x-0 z-[10000] flex flex-col items-center gap-2 px-3"
      style={{
        bottom: `calc(var(--sab) + 12px + var(--toast-lift, 0px))`,
        // Above the mini player and the tab bar on a phone; the bar on a wide screen.
        ['--toast-lift' as string]: playerOn ? 'calc(var(--tab-h) + var(--mini-h) + 20px)' : 'calc(var(--tab-h) + 8px)',
      }}
    >
      <style>{`@media (min-width: 768px) { [data-toasts] { --toast-lift: ${playerOn ? 'calc(var(--bar-h) + 8px)' : '8px'} !important; } }`}</style>
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>,
    document.body,
  );
}
