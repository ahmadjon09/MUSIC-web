import { t } from '../lib/i18n';
import { usePrefs } from '../stores/prefs';
import { Activity, WifiOff } from 'lucide-react';
import { pingTone, usePing } from '../lib/ping';
import { cn } from '../lib/cn';
import { useOnline } from './hooks';

const TONE: Record<'ok' | 'warn' | 'danger' | 'idle', { dot: string; text: string }> = {
  ok: { dot: 'bg-ok', text: 'text-ok' },
  warn: { dot: 'bg-warn', text: 'text-warn' },
  danger: { dot: 'bg-danger', text: 'text-danger' },
  idle: { dot: 'bg-ink-2', text: 'text-ink-2' },
};

function describe(state: ReturnType<typeof usePing>['state'], ms: number | null): string {
  if (state === 'offline') return t('Offline');
  if (state === 'unreachable') return t('Server unreachable');
  if (ms === null) return t('Measuring…');
  return `${ms} ms`;
}

/**
 * A small, live readout of the connection to the API: a coloured dot and the round
 * trip in milliseconds. Tapping it measures again.
 *
 * It sits where a player bar has its status: next to the transport on a phone, and in
 * the sidebar footer on a wide screen. It is not decoration — on a slow link it is the
 * explanation for the softer cover and the lower audio rung, and when the API stops
 * answering it is the first thing that says so.
 */
export function PingBadge({ compact = false, className }: { compact?: boolean; className?: string }) {
  const ping = usePing();
  const online = useOnline();
  const shown = usePrefs((state) => state.pingVisible);
  const tone = pingTone(ping.ms, online ? ping.state : 'offline');
  const label = online ? describe(ping.state, ping.ms) : t('Offline');
  if (!shown) return null;

  return (
    <button
      type="button"
      onClick={() => void import('../lib/ping').then((module) => module.pingClient.ping())}
      title={t('Connection to the server: {v0}. Tap to measure again.', { v0: label })}
      aria-label={t('Connection to the server: {v0}. Tap to measure again.', { v0: label })}
      className={cn(
        'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold tabular-nums transition-colors hover:bg-surface-2',
        TONE[tone].text,
        className,
      )}
    >
      {tone === 'danger' ? <WifiOff size={14} aria-hidden /> : <span aria-hidden className={cn('size-1.5 rounded-full', TONE[tone].dot)} />}
      {!compact && <span>{label}</span>}
      {compact && <span className="sr-only">{label}</span>}
    </button>
  );
}

/** The row version for the Profiles/Status settings groups: icon, wording, live value. */
export function PingRow({ onOpen }: { onOpen?: () => void }) {
  const ping = usePing();
  const online = useOnline();
  const tone = pingTone(ping.ms, online ? ping.state : 'offline');
  const label = online ? describe(ping.state, ping.ms) : t('Offline');
  const worst = ping.worstMs !== null && ping.worstMs !== ping.ms ? t('worst {v0} ms', { v0: ping.worstMs }) : null;
  return (
    <button
      type="button"
      onClick={onOpen ?? (() => void import('../lib/ping').then((module) => module.pingClient.ping()))}
      className="flex min-h-14 w-full items-center gap-4 px-4 text-left transition-colors hover:bg-surface-2 active:bg-surface-3">
      <Activity size={22} aria-hidden className="text-ink-1" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] font-medium">{t('Connection')}</span>
        <span className="block truncate text-[13px] text-ink-2">{worst ? `${t('Server ping')}: ${worst}` : t('Server ping')}</span>
      </span>
      <span className={cn('inline-flex items-center gap-1.5 text-[14px] font-semibold tabular-nums', TONE[tone].text)}>
        <span aria-hidden className={cn('size-2 rounded-full', TONE[tone].dot)} />
        {label}
      </span>
    </button>
  );
}
