import { useEffect, useState } from "react";
type Day = {
  date: string;
  samples: number;
  uptime: number | null;
  latency_ms: number | null;
  http_5xx: number;
  parse_failures: number;
  error_rate: number | null;
};
type Provider = {
  id: string;
  label: string;
  state: string;
  days: Day[];
  last_observed_at: number | null;
};
export default function ServerStatus() {
  const [providers, setProviders] = useState<Provider[]>([]),
    [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const r = await fetch("/api/v1/status");
        if (!r.ok) throw Error();
        const data = await r.json();
        if (active) {
          setProviders(data.providers);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      }
    };
    void load();
    const timer = setInterval(load, 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <div className="space-y-6" aria-live="polite">
      <p className="text-sm text-ink-2">
        Measured catalog availability over the last 90 days. Empty cells mean no
        observations. Availability is the share of successful checks, not a
        promise of future uptime.
      </p>
      {error && <p role="alert">Status updates are temporarily unavailable.</p>}
      {!providers.length && !error && <p>Loading observations…</p>}
      {providers.map((p) => (
        <section
          key={p.id}
          className="rounded-2xl border border-line bg-surface-1 p-5"
        >
          <div className="flex justify-between gap-4">
            <h2 className="font-semibold">{p.label}</h2>
            <span
              className={
                p.state === "operational" ? "text-green-400" : "text-amber-400"
              }
            >
              {p.state}
            </span>
          </div>
          <p className="mt-2 text-xs text-ink-2">
            Last checked:{" "}
            {p.last_observed_at
              ? new Date(p.last_observed_at).toLocaleString()
              : "Not yet observed"}
          </p>
          <div
            className="my-5 grid gap-1"
            style={{ gridTemplateColumns: "repeat(30,minmax(0,1fr))" }}
          >
            {p.days.map((d) => (
              <div
                key={d.date}
                tabIndex={0}
                className="h-5 rounded-sm"
                style={{
                  background:
                    d.uptime === null
                      ? "#33312e"
                      : d.uptime >= 99
                        ? "#5fa860"
                        : d.uptime >= 80
                          ? "#c98a3c"
                          : "#b45454",
                }}
                title={`${d.date}: ${d.samples} checks; availability ${d.uptime === null ? "unknown" : d.uptime.toFixed(1) + "%"}; mean latency ${d.latency_ms ?? "—"} ms; server failures ${d.http_5xx}; invalid responses ${d.parse_failures}; error rate ${d.error_rate === null ? "unknown" : (d.error_rate * 100).toFixed(1) + "%"}`}
                aria-label={`${d.date}, ${d.uptime === null ? "no observations" : d.uptime.toFixed(1) + "% available"}`}
              />
            ))}
          </div>
          <div className="flex justify-between text-xs text-ink-2">
            <span>{p.days[0]?.date}</span>
            <span>Today</span>
          </div>
        </section>
      ))}
      <p className="text-xs text-ink-2">
        Green: ≥99% · Amber: ≥80% · Red: below 80% · Gray: unknown. Hover or
        focus a day for latency and failure counts.
      </p>
    </div>
  );
}
