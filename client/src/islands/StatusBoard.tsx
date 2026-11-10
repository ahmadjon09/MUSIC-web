/**
 * Live server status.
 *
 * Two numbers, both measured rather than claimed:
 *
 *   · availability — the share of the server's own health observations that
 *     came back healthy inside the window it reports (one sample a minute, so
 *     the window is honest about how much it has seen);
 *   · latency — the round trip of this browser's own request, measured here
 *     because a server cannot time its own network.
 *
 * The board refreshes itself while the tab is visible and stops when it is not:
 * a status page left open overnight should not cost a request every 15 seconds.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Icon } from './Icon';
import type { ServiceStatus } from '../lib/types';

const REFRESH_MS = 15_000;
const HISTORY = 24;

interface Sample {
  at: number;
  ms: number;
  ok: boolean;
}

interface Props {
  initial: ServiceStatus | null;
}

function clockOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function Card({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'neutral' | 'good' | 'warn';
}) {
  const color =
    tone === 'good' ? 'text-ink-0' : tone === 'warn' ? 'text-[var(--color-warn,#e8a33d)]' : 'text-ink-0';
  return (
    <div className="rounded-[14px] border border-line bg-surface-1 p-4">
      <p className="text-[11px] uppercase tracking-[0.12em] text-ink-2">{label}</p>
      <p className={`mt-1.5 text-[22px] font-semibold leading-none nums ${color}`}>{value}</p>
      {hint && <p className="mt-2 text-[11.5px] leading-snug text-ink-2">{hint}</p>}
    </div>
  );
}

export default function StatusBoard({ initial }: Props) {
  const [snapshot, setSnapshot] = useState<ServiceStatus | null>(initial);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number>(() => Date.now());
  const alive = useRef(true);

  const poll = useCallback(async () => {
    if (document.visibilityState === 'hidden') return;
    setPending(true);
    const started = performance.now();
    try {
      const next = await api.status();
      if (!alive.current) return;
      const ms = Math.round(performance.now() - started);
      setSnapshot(next);
      setFailed(false);
      setCheckedAt(Date.now());
      setSamples((current) => [...current, { at: Date.now(), ms, ok: next.status === 'ok' }].slice(-HISTORY));
    } catch {
      if (!alive.current) return;
      setFailed(true);
      setSamples((current) =>
        [...current, { at: Date.now(), ms: Math.round(performance.now() - started), ok: false }].slice(-HISTORY),
      );
    } finally {
      if (alive.current) setPending(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void poll();
    const timer = window.setInterval(() => void poll(), REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [poll]);

  const healthy = !failed && snapshot?.status === 'ok';
  const latencies = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const median = latencies.length ? latencies[Math.floor(latencies.length / 2)]! : null;
  const latest = samples.at(-1)?.ms ?? null;
  const uptimePercent = snapshot?.window.uptime_percent;
  const barMax = Math.max(80, ...samples.map((sample) => sample.ms));

  const stateLabel = failed ? 'No response' : healthy ? 'All systems operational' : 'Degraded performance';
  const stateTone = failed ? 'bad' : healthy ? 'good' : 'warn';

  return (
    <div className="space-y-6">
      <section
        aria-label="Current state"
        className={`flex flex-wrap items-center gap-3 rounded-[16px] border p-4 sm:p-5 ${
          stateTone === 'good'
            ? 'border-[color-mix(in_oklab,var(--color-ink-0)_10%,transparent)] bg-surface-1'
            : stateTone === 'warn'
              ? 'border-[var(--color-accent-soft)] bg-surface-1'
              : 'border-line bg-surface-1'
        }`}
      >
        <span
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${
            stateTone === 'good'
              ? 'bg-[var(--color-accent-soft)] text-accent'
              : stateTone === 'warn'
                ? 'bg-surface-3 text-ink-0'
                : 'bg-surface-3 text-ink-2'
          }`}
        >
          <Icon
            name={stateTone === 'good' ? 'circle-check' : stateTone === 'warn' ? 'activity' : 'wifi-off'}
            size={20}
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-ink-0">{stateLabel}</p>
          <p className="mt-0.5 text-[12px] text-ink-2">
            Checked at {new Date(checkedAt).toLocaleTimeString()} · refreshes every {REFRESH_MS / 1000}s
          </p>
        </div>
        <button
          type="button"
          onClick={() => void poll()}
          disabled={pending}
          className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-line px-3.5 text-[12.5px] text-ink-1 transition-colors hover:border-line-strong hover:text-ink-0 disabled:opacity-60"
        >
          <Icon name="refresh" size={14} className={pending ? 'spin' : ''} />
          Refresh
        </button>
      </section>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card
          label="Availability"
          value={uptimePercent == null ? '—' : `${uptimePercent}%`}
          hint={
            snapshot
              ? `${snapshot.window.healthy} of ${snapshot.window.samples} checks healthy in the last ${Math.round(
                  snapshot.window.window_seconds / 60,
                )} min`
              : 'No observations yet'
          }
          tone={uptimePercent != null && uptimePercent < 99 ? 'warn' : 'good'}
        />
        <Card
          label="Server uptime"
          value={snapshot?.uptime_human ?? '—'}
          hint="Since the current process started"
        />
        <Card
          label="API latency"
          value={latest == null ? '—' : `${latest} ms`}
          hint={median == null ? 'Measured from this browser' : `Median ${median} ms over ${samples.length} checks`}
        />
        <Card label="API version" value={snapshot?.version ?? '—'} hint="Reported by the API itself" />
      </div>

      <section className="rounded-[16px] border border-line bg-surface-1 p-4 sm:p-5" aria-labelledby="checks-heading">
        <h2 id="checks-heading" className="text-[15px] font-semibold tracking-[-0.01em]">
          Components
        </h2>
        <ul className="mt-3 divide-y divide-[var(--color-line)]">
          {(snapshot?.checks ?? []).map((check) => (
            <li key={check.name} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
              <span className={check.ok ? 'text-accent' : 'text-ink-2'}>
                <Icon name={check.ok ? 'circle-check' : 'circle-x'} size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium text-ink-0">{check.name}</span>
                <span className="block text-[12px] text-ink-2">{check.detail}</span>
              </span>
              <span
                className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                  check.ok ? 'bg-[var(--color-accent-soft)] text-accent' : 'bg-surface-3 text-ink-1'
                }`}
              >
                {check.ok ? 'Operational' : 'Attention'}
              </span>
            </li>
          ))}
          {!snapshot && (
            <li className="py-3 text-[13px] text-ink-2">
              The API did not answer the first check. The board keeps trying every {REFRESH_MS / 1000} seconds.
            </li>
          )}
        </ul>
      </section>

      <section className="rounded-[16px] border border-line bg-surface-1 p-4 sm:p-5" aria-labelledby="latency-heading">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="latency-heading" className="text-[15px] font-semibold tracking-[-0.01em]">
            Response times
          </h2>
          <span className="text-[11.5px] text-ink-2">Last {samples.length || 0} checks</span>
        </div>
        {samples.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-ink-2">Collecting the first measurements…</p>
        ) : (
          <div className="mt-3 flex h-16 items-end gap-1" role="img" aria-label={`Response times for the last ${samples.length} checks`}>
            {samples.map((sample, index) => (
              <span
                key={`${sample.at}-${index}`}
                title={`${sample.ms} ms`}
                className={`flex-1 rounded-t-[3px] ${sample.ok ? 'bg-accent/70' : 'bg-surface-4'}`}
                style={{ height: `${Math.max(8, Math.round((sample.ms / barMax) * 100))}%` }}
              />
            ))}
          </div>
        )}
        <p className="mt-3 text-[11.5px] leading-relaxed text-ink-2">
          Availability counts the server's own health samples, taken once a minute while it runs. It is not a
          lifetime average and it is not a promise: when the process restarts, the window starts again.
        </p>
      </section>
    </div>
  );
}
