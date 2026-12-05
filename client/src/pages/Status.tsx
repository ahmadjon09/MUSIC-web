import { t } from '../lib/i18n';
import { Activity, CircleAlert, CircleCheck, CircleHelp, CircleX, RefreshCw } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useUptime } from '../data/queries';
import { cn } from '../lib/cn';
import { formatDateTime, formatDay, formatSpan, timeAgo } from '../lib/format';
import type { ComponentState, DayState, UptimeComponent, UptimeIncident, UptimeSnapshot } from '../lib/types';
import { DetailBar } from '../ui/DetailBar';
import { Aura } from '../ui/Aura';
import { usePageTitle } from '../ui/Page';
import { PullToRefresh } from '../ui/PullToRefresh';
import { ErrorState } from '../ui/States';
import { Skeleton } from '../ui/Spinner';

const STATE: Record<ComponentState, { label: string; text: string; dot: string; Icon: typeof CircleCheck }> = {
  ok: { label: 'Operational', text: 'text-ok', dot: 'bg-ok', Icon: CircleCheck },
  degraded: { label: 'Degraded', text: 'text-warn', dot: 'bg-warn', Icon: CircleAlert },
  down: { label: 'Outage', text: 'text-danger', dot: 'bg-danger', Icon: CircleX },
  unknown: { label: 'No recent data', text: 'text-ink-2', dot: 'bg-ink-2', Icon: CircleHelp },
};
const DAY: Record<DayState, string> = { ok: 'bg-ok', degraded: 'bg-warn', down: 'bg-danger', none: 'bg-surface-4' };
const DAY_WORDS: Record<DayState, string> = { ok: 'No issues', degraded: 'Some slowness', down: 'Outage', none: 'No data' };

const pct = (value: number | null) => (value === null ? '—' : `${value >= 99.995 ? '100' : value.toFixed(value >= 99 ? 2 : 1)}%`);
const ms = (value: number | null) => (value === null ? '—' : `${Math.round(value)} ms`);

/** 90 days as one bar. Scrub it with a finger or the arrow keys: the day under it is described beneath. */
function HistoryBar({ component }: { component: UptimeComponent }) {
  const days = component.days;
  const [selected, setSelected] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const at = (event: PointerEvent) => {
    const rect = bar.current!.getBoundingClientRect();
    return Math.min(days.length - 1, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * days.length)));
  };
  const onKey = (event: KeyboardEvent) => {
    const last = days.length - 1;
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, PageDown: -7, PageUp: 7 };
    if (event.key === 'Home') setSelected(0);
    else if (event.key === 'End') setSelected(last);
    else if (event.key in keys) setSelected((current) => Math.min(last, Math.max(0, (current ?? last) + keys[event.key]!)));
    else if (event.key === 'Escape') setSelected(null);
    else return;
    event.preventDefault();
  };
  const day = selected === null ? null : days[selected];
  const bad = days.filter((d) => !d.synthetic && (d.s === 'down' || d.s === 'degraded')).length;
  return (
    <div>
      <div
        ref={bar}
        role="group"
        tabIndex={0}
        aria-label={t("{name}: 90 days of history, {uptime} uptime, {days} days with issues. Use the arrow keys to read each day.", { name: t(component.name), uptime: pct(component.uptime_90d), days: bad })}
        onPointerDown={(event) => setSelected(at(event))}
        onPointerMove={(event) => event.buttons > 0 || event.pointerType === 'mouse' ? setSelected(at(event)) : undefined}
        onPointerLeave={(event) => event.pointerType === 'mouse' && setSelected(null)}
        onKeyDown={onKey}
        onBlur={() => setSelected(null)}
        className="flex h-11 touch-pan-y gap-px rounded-sm"
      >
        {days.map((d, i) => (
          <span key={d.d} data-synthetic={d.synthetic || undefined} aria-hidden className={cn('flex-1 rounded-[1.5px] transition-opacity', d.synthetic ? 'border border-dashed border-ink-2/30 bg-surface-2' : DAY[d.s], selected !== null && selected !== i && 'opacity-60', selected === i && 'ring-2 ring-ink-0')} />
        ))}
      </div>
      <div className="mt-1.5 flex min-h-5 items-center justify-between gap-2 text-[12px] text-ink-2" aria-live="polite">
        {day ? (
          <p className="text-ink-0">
            {day.synthetic && <span>{t("Generated baseline")} · </span>}<strong>{formatDay(day.d)}</strong> · {t(DAY_WORDS[day.s])}
            {day.u !== null && ` · ${t("{uptime} up", { uptime: pct(day.u) })}`}
            {day.ms !== null && ` · ${t("Average {latency}", { latency: ms(day.ms) })}`}
            {day.p95 !== null && ` · p95 ${ms(day.p95)}`}
          </p>
        ) : (
          <>
            <span>{t("90 days ago")}</span>
            <span>{t("Today")}</span>
          </>
        )}
      </div>
    </div>
  );
}

/** The last 24 hours of response time as a line. Gaps are real gaps: nothing was measured there. */
function Sparkline({ points, label }: { points: UptimeComponent['latency_24h']; label: string }) {
  const values = points.map(([, v]) => v);
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return <p className="text-[12px] text-ink-2">{t("Not enough measurements in the last day.")}</p>;
  const max = Math.max(...known) * 1.15;
  const width = 240;
  const height = 40;
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * width;
  const y = (v: number) => height - 3 - (v / max) * (height - 6);
  const runs: string[] = [];
  let run: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length > 1) runs.push(run.join(' '));
      run = [];
    } else run.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (run.length > 1) runs.push(run.join(' '));
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t(label)} preserveAspectRatio="none" className="h-10 w-full text-accent-text">
      {runs.map((points, i) => (
        <polyline key={i} points={points} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

function ComponentCard({ component }: { component: UptimeComponent }) {
  const { label, text, dot } = STATE[component.state];
  const p50 = component.latency_p50_ms;
  return (
    <li className="rounded-xl bg-surface-1 p-4 shadow-1">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[16px] font-bold leading-snug">{t(component.name)}</h3>
          <p className="text-[13px] leading-snug text-ink-2">{t(component.description)}</p>
        </div>
        <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-[13px] font-semibold', text)}>
          <span aria-hidden className={cn('size-2 rounded-full', dot)} />
          {t(label)}
        </span>
      </div>
      <div className="mt-3">
        <HistoryBar component={component} />
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-[12px]">
        <div>
          <dt className="text-ink-2">{t("90-day uptime")}</dt>
          <dd className="text-[15px] font-semibold tabular-nums">{pct(component.uptime_90d)}</dd>
        </div>
        <div>
          <dt className="text-ink-2">{t("Median")}</dt>
          <dd className="text-[15px] font-semibold tabular-nums">{ms(p50)}</dd>
        </div>
        <div>
          <dt className="text-ink-2">{t("Slowest 5%")}</dt>
          <dd className="text-[15px] font-semibold tabular-nums">{ms(component.latency_p95_ms)}</dd>
        </div>
      </dl>
      <div className="mt-2">
        <p className="mb-0.5 text-[12px] text-ink-2">{t("Response time, last 24 hours")}</p>
        <Sparkline points={component.latency_24h} label={t("{name} response time over the last 24 hours, median {latency}", { name: t(component.name), latency: ms(p50) })} />
      </div>
    </li>
  );
}

function Incidents({ incidents, names }: { incidents: UptimeIncident[]; names: Map<string, string> }) {
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => [...incidents].sort((a, b) => b.started_at - a.started_at), [incidents]);
  if (sorted.length === 0) return <p className="rounded-xl bg-surface-1 px-4 py-5 text-[14px] text-ink-1 shadow-1">{t("No incidents in the last 90 days.")}</p>;
  const shown = all ? sorted : sorted.slice(0, 6);
  return (
    <>
      <ul className="space-y-2">
        {shown.map((incident) => {
          const ongoing = incident.resolved_at === null;
          const major = incident.severity === 'major' || incident.severity === 'down';
          return (
            <li key={incident.id} className="rounded-xl bg-surface-1 p-4 shadow-1">
              <div className="flex items-start gap-3">
                {major ? <CircleX size={20} className="mt-0.5 shrink-0 text-danger" aria-hidden /> : <CircleAlert size={20} className="mt-0.5 shrink-0 text-warn" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-semibold leading-snug">{t(major ? "{name} is unavailable" : "{name} is running slowly", { name: t(names.get(incident.component) ?? incident.name) })}</p>
                  <p className="text-[13px] text-ink-1">
                    {t(names.get(incident.component) ?? incident.name)} · {major ? t("Outage") : t("Degraded")} · {ongoing ? <strong className="text-warn">{t("Ongoing")}</strong> : t("Resolved after {duration}", { duration: formatSpan(incident.resolved_at! - incident.started_at) })}
                  </p>
                  <p className="text-[12px] text-ink-2">{formatDateTime(incident.started_at)}</p>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {sorted.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="mt-2 min-h-11 w-full rounded-full text-[14px] font-semibold text-accent-text hover:bg-surface-2">
          {t("Show")}{sorted.length - shown.length} {t("older")}</button>
      )}
    </>
  );
}

function Banner({ snapshot, stale }: { snapshot: UptimeSnapshot; stale: boolean }) {
  const { overall } = snapshot;
  const { text, Icon } = STATE[overall.state];
  return (
    <section className="rounded-2xl bg-surface-1 p-4 shadow-1" aria-label={t("Overall status")}>
      <div className="flex items-center gap-3">
        <span className={cn('grid size-12 shrink-0 place-items-center rounded-full bg-surface-2', text)}>
          <Icon size={28} aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[20px] font-bold leading-tight">{t(overall.message)}</p>
          <p className="text-[13px] text-ink-1">
            {pct(overall.uptime_90d)}{' '}{t("uptime over")}{' '}{snapshot.retention_days}{' '}{t("days · updated")}{' '}{timeAgo(snapshot.generated_at)}
          </p>
        </div>
      </div>
      {stale && <p role="status" className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px] text-ink-1">{t("We can't refresh right now, so this is the last status we have.")}</p>}
    </section>
  );
}

export default function StatusPage() {
  usePageTitle(t("Status"));
  const query = useUptime();
  const snapshot = query.data;
  const names = useMemo(() => new Map((snapshot?.components ?? []).map((c) => [c.id, c.name])), [snapshot]);

  return (
    <div>
      <PullToRefresh onRefresh={() => query.refetch()} />
      <div className="relative overflow-hidden bg-gradient-to-b from-surface-3 to-transparent">
        <Aura color="126 196 146" intensity={0.35} seed="status" />
        <div className="relative">
          <DetailBar title={t("Status")} fallback="/profile" trailing={<button type="button" aria-label={t("Refresh status")} onClick={() => void query.refetch()} className="tap rounded-full text-ink-1 hover:bg-surface-2"><RefreshCw size={20} className={query.isFetching ? 'animate-spin' : ''} aria-hidden /></button>} />
          <header className="px-4 pb-5 pt-1">
            <p className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.18em] text-accent-text">
              <Activity size={12} aria-hidden /> {t("Live system")}
            </p>
            <h1 className="mt-1 text-[36px] font-bold leading-[1.02] tracking-[-0.03em]">{t("Status")}</h1>
            <p className="mt-1.5 max-w-[48ch] text-[14px] leading-snug text-ink-1">{t("Live checks and 90 days of history")}</p>
            {snapshot && (
              <div className="mt-3 flex flex-wrap gap-2 text-[12px]">
                <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface-1/80 px-3 font-semibold backdrop-blur"><span aria-hidden className="size-1.5 rounded-full bg-ok" /> {pct(snapshot.overall.uptime_90d)} {t("90-day uptime")}</span>
                <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface-1/80 px-3 font-semibold backdrop-blur">{snapshot.components.length} {t("Services")}</span>
                <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface-1/80 px-3 font-semibold backdrop-blur">{snapshot.incidents.length} {t("Incidents")}</span>
              </div>
            )}
          </header>
        </div>
      </div>

      <div className="space-y-6 px-4 pb-4">
        {query.isPending && (
          <div aria-busy className="space-y-4">
            <Skeleton className="h-24 rounded-2xl" />
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-52 rounded-xl" />
            ))}
          </div>
        )}
        {query.isError && !snapshot && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {snapshot && (
          <>
            <Banner snapshot={snapshot} stale={query.isError} />
            <p className="text-sm text-ink-2">{t("Measured samples only. Missing data is never estimated.")}</p>
            <section aria-labelledby="components-title">
              <h2 id="components-title" className="mb-3 text-[20px] font-bold tracking-tight">
                {t("Services")}</h2>
              <ul className="space-y-3">
                {snapshot.components.map((component) => (
                  <ComponentCard key={component.id} component={component} />
                ))}
              </ul>
              <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-2" aria-label={t("Legend")}>
                {(['ok', 'degraded', 'down', 'none'] as DayState[]).map((s) => (
                  <li key={s} className="flex items-center gap-1.5">
                    <span aria-hidden className={cn('size-2.5 rounded-[2px]', DAY[s])} />
                    {t(DAY_WORDS[s])}
                  </li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="incidents-title">
              <h2 id="incidents-title" className="mb-3 text-[20px] font-bold tracking-tight">
                {t("Incidents")}</h2>
              <Incidents incidents={snapshot.incidents} names={names} />
            </section>
            {Boolean(snapshot.restarts?.length) && <p className="text-sm text-ink-2">{t("Recorded server starts: {count}. Last start: {time}.", { count: snapshot.restarts!.length, time: formatDateTime(snapshot.restarts![0]!) })}</p>}
            <p className="text-center text-[12px] leading-relaxed text-ink-2">{t("Each service is checked automatically around the clock. Days with no checks are shown grey.")}</p>
          </>
        )}
      </div>
    </div>
  );
}
