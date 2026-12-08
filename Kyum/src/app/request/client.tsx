"use client";

import { useState } from "react";
import { CheckCircle2, Clock, Music4, PlusCircle, ShieldAlert } from "lucide-react";
import { useLibrary } from "@/stores/library";
import { useAuth } from "@/stores/auth";
import { useUi } from "@/stores/ui";
import { ago } from "@/lib/format";
import { EmptyState } from "@/components/ui/EmptyState";

const STATUS_LABEL: Record<string, string> = {
  queued: "Kutilmoqda",
  searching: "Qidirilmoqda",
  found: "Topildi",
  unavailable: "Mavjud emas",
  rejected: "Rad etildi",
};

function StatusIcon({ status }: { status: string }) {
  if (status === "found") return <CheckCircle2 size={14} className="text-ok" aria-hidden />;
  if (status === "unavailable" || status === "rejected") return <ShieldAlert size={14} className="text-danger" aria-hidden />;
  return <Clock size={14} className="text-ink-3" aria-hidden />;
}

/**
 * Talab (song request): ask for a track, watch its status move. Requests are
 * stored with the account (or locally as a guest) through the same account
 * state document everything else uses.
 */
export default function RequestPage() {
  const { requests, addRequest } = useLibrary();
  const user = useAuth((state) => state.user);
  const toast = useUi((state) => state.toast);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = query.trim();
    if (value.length < 2 || busy) return;
    setBusy(true);
    try {
      await addRequest(value);
      setQuery("");
      toast("Talab yuborildi");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-enter mx-auto max-w-xl px-4 pt-8 pb-10 sm:px-6">
      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-accent">
        <Music4 size={13} /> Talab
      </p>
      <h1 className="mt-1 text-2xl font-black tracking-tight">Qo&apos;shiq so&apos;rang</h1>
      <p className="mb-5 mt-1 text-sm text-ink-3">
        Kerakli trekni yozing — katalogga qo&apos;shilsa, holati shu yerda yangilanadi.
        {!user && " (Mehmon sifatida ham saqlanadi, hisobga kirsa sinxronlanadi.)"}
      </p>

      <form onSubmit={submit} className="flex gap-2" role="search">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Ijrochi — qo'shiq nomi"
          aria-label="Talab matni"
          className="min-w-0 flex-1 rounded-full border border-line bg-surface px-4 py-3 text-sm outline-none transition focus:border-accent"
        />
        <button
          type="submit"
          disabled={busy || query.trim().length < 2}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-4 py-3 text-sm font-bold text-white shadow-lg shadow-accent/25 transition hover:brightness-110 disabled:opacity-40"
        >
          <PlusCircle size={16} /> So&apos;rash
        </button>
      </form>

      <section className="mt-7" aria-label="Talablarim">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-ink-3">Talablarim</h2>
        {requests.length === 0 ? (
          <EmptyState icon={Music4} title="Talablar yo'q" description="Birinchi so'rovingizni yuboring — holatini shu yerda kuzatasiz." />
        ) : (
          <ul className="flex flex-col gap-2">
            {requests.map((request, index) => (
              <li key={`${request.query}-${request.created_at}-${index}`} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{request.query}</p>
                  <p className="text-[11px] text-ink-3">{ago(request.created_at)}</p>
                </div>
                <span className="flex shrink-0 items-center gap-1.5 text-xs font-bold text-ink-2">
                  <StatusIcon status={request.status} />
                  {STATUS_LABEL[request.status] ?? request.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
