import { useEffect, useState } from 'react';
import { API_BASE } from '../lib/api';
import { Icon } from './Icon';
interface Probe { at: number; ok: boolean; ms: number; status: string; uptime?: number }
export default function ServerStatus() {
  const [samples, setSamples] = useState<Probe[]>([]);
  useEffect(() => {
    let active = true;
    let busy = false;
    let controller: AbortController | undefined;
    async function check() {
      if (busy || document.hidden) return;
      busy = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 10_000);
      const start = performance.now();
      let probe: Probe;
      try {
        const response = await fetch(`${API_BASE}/api/v1/status`, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('probe_failed');
        const data = await response.json();
        if (!['ok', 'degraded'].includes(data.status)) throw new Error('invalid_probe');
        probe = { at: Date.now(), ok: data.status === 'ok', ms: Math.round(performance.now() - start), status: data.status, uptime: data.uptime_seconds };
      } catch {
        probe = { at: Date.now(), ok: false, ms: Math.round(performance.now() - start), status: 'unreachable' };
      } finally { clearTimeout(timeout); busy = false; }
      if (active) setSamples(previous => [...previous.slice(-119), probe]);
    }
    void check();
    const interval = setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => { active = false; clearInterval(interval); controller?.abort(); document.removeEventListener('visibilitychange', check); };
  }, []);
  const last = samples.at(-1);
  const availability = samples.length ? (samples.filter(s => s.ok).length / samples.length * 100).toFixed(1) : null;
  return <section aria-live="polite" className="mt-8 space-y-5">
    <div className="flex items-center gap-3 rounded-2xl border border-line bg-surface-1 p-5">
      <Icon name={!last ? 'spinner' : last.ok ? 'check' : 'alert'} />
      <h2 className="text-lg font-medium">{!last ? 'Checking API…' : last.status === 'ok' ? 'API operational' : last.status === 'degraded' ? 'Service degraded' : 'API unreachable from this browser'}</h2>
    </div>
    <dl className="grid gap-3 sm:grid-cols-3">
      {[
        ['API response', last ? `${last.ms} ms` : '—'],
        ['Observed availability', availability ? `${availability}%` : '—'],
        ['Process uptime', last?.uptime != null ? `${Math.floor(last.uptime / 3600)}h ${Math.floor(last.uptime / 60) % 60}m` : '—'],
      ].map(([label, value]) => <div key={label} className="rounded-xl border border-line p-4"><dt className="text-xs text-ink-2">{label}</dt><dd className="mt-2 text-xl nums">{value}</dd></div>)}
    </dl>
    <div className="flex h-12 items-end gap-1 overflow-hidden" aria-label="Recent health checks">
      {samples.map(s => <span key={s.at} title={`${new Date(s.at).toLocaleTimeString()}: ${s.status}`} className={`h-9 min-w-2 flex-1 rounded-sm ${s.ok ? 'bg-accent' : 'bg-red-400'}`} />)}
    </div>
    <p className="text-xs leading-relaxed text-ink-2">{last ? `Last checked ${new Date(last.at).toLocaleTimeString()}. ` : ''}Availability covers {samples.length} checks in this page visit, not a historical SLA. Response times include your network. Process uptime resets on restart. Catalogue and streaming availability may differ.</p>
  </section>;
}
