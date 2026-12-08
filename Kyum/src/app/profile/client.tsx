"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LogOut, User } from "lucide-react";
import { useAuth } from "@/stores/auth";
import { useLibrary } from "@/stores/library";
import { displayName } from "@/lib/format";
import { api } from "@/lib/api";
import { PageSpinner } from "@/components/ui/Spinner";

/** Profile: who you are, what you have, and the way out. */
export default function ProfilePage() {
  const { user, ready, logout } = useAuth();
  const { likes, history, playlists } = useLibrary();
  const [stats, setStats] = useState<{ tracks: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    void api
      .accountState()
      .then((state) => setStats({ tracks: (state.history ?? []).length }))
      .catch(() => setStats({ tracks: history.length }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (!ready) return <PageSpinner />;

  if (!user) {
    return (
      <div className="page-enter mx-auto max-w-md px-4 pt-10 text-center sm:px-6">
        <span className="mx-auto mb-4 grid size-16 place-items-center rounded-full bg-surface-2 text-ink-3">
          <User size={26} />
        </span>
        <h1 className="text-xl font-black">Hisobingizga kiring</h1>
        <p className="mt-1.5 text-sm text-ink-3">Kutubxona, pleylistlar va sozlamalar hisobga bog&apos;langan.</p>
        <div className="mt-5 flex justify-center gap-2">
          <Link href="/login" className="rounded-full bg-accent px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-accent/25">
            Kirish
          </Link>
          <Link href="/register" className="rounded-full border border-line px-5 py-2.5 text-sm font-bold">
            Ro&apos;yxatdan o&apos;tish
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page-enter mx-auto max-w-md px-4 pt-8 sm:px-6">
      <header className="flex items-center gap-4">
        {user.avatar_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={user.avatar_url} alt="" className="size-20 rounded-full object-cover ring-4 ring-accent/30" />
        ) : (
          <span className="grid size-20 place-items-center rounded-full bg-gradient-to-br from-accent to-accent-2 text-3xl font-black text-white ring-4 ring-accent/30">
            {displayName(user).slice(0, 1).toUpperCase()}
          </span>
        )}
        <div className="min-w-0">
          <h1 className="truncate text-xl font-black tracking-tight">{displayName(user)}</h1>
          <p className="truncate text-sm text-ink-3">{user.email}</p>
        </div>
      </header>

      <dl className="mt-6 grid grid-cols-3 gap-3">
        {[
          { label: "Yoqqanlar", value: Object.keys(likes).length },
          { label: "Pleylistlar", value: playlists.length },
          { label: "Tinglangan", value: stats?.tracks ?? history.length },
        ].map((stat) => (
          <div key={stat.label} className="rounded-2xl border border-line bg-surface px-3 py-3.5 text-center">
            <dt className="text-[11px] font-bold uppercase tracking-wider text-ink-3">{stat.label}</dt>
            <dd className="mt-0.5 text-xl font-black tabular-nums">{stat.value}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 flex flex-col gap-2">
        <Link href="/settings" className="rounded-xl border border-line bg-surface px-4 py-3 text-sm font-bold transition hover:border-ink-3/40">
          Sozlamalar
        </Link>
        <Link href="/request" className="rounded-xl border border-line bg-surface px-4 py-3 text-sm font-bold transition hover:border-ink-3/40">
          Talablarim
        </Link>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await logout();
            setBusy(false);
          }}
          className="flex items-center justify-center gap-2 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm font-bold text-danger transition hover:bg-danger/15 disabled:opacity-50"
        >
          <LogOut size={15} /> {busy ? "Chiqilmoqda…" : "Chiqish"}
        </button>
      </div>
    </div>
  );
}
