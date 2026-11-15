import { WifiOff } from 'lucide-react';
import { useOnline } from '../ui/hooks';

/** A quiet strip at the top while there is no connection. What is saved still works. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div role="status" className="flex min-h-9 flex-none items-center justify-center gap-2 bg-surface-3 px-4 pt-[var(--sat)] text-[13px] font-medium text-ink-1" style={{ animation: 'banner-in 0.25s var(--ease-out)' }}>
      <WifiOff size={16} aria-hidden />
      You&apos;re offline. Your saved library is available. Streaming requires a connection.
    </div>
  );
}
