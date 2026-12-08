"use client";

import { useState } from "react";
import { useUi } from "@/stores/ui";
import { useAuth } from "@/stores/auth";
import { useLibrary } from "@/stores/library";
import { A } from "@/components/A";

interface RowProps {
  title: string;
  description: string;
  children: React.ReactNode;
}

function Row({ title, description, children }: RowProps) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border border-line bg-surface px-4 py-3.5">
      <div className="min-w-0">
        <p className="text-sm font-bold">{title}</p>
        <p className="mt-0.5 text-xs text-ink-3">{description}</p>
      </div>
      {children}
    </div>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition ${checked ? "bg-accent" : "bg-surface-2"}`}
    >
      <span
        className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`}
      />
    </button>
  );
}

/** Settings: appearance, playback, account — nothing hidden in submenus. */
export default function SettingsPage() {
  const { theme, toggleTheme } = useUi();
  const user = useAuth((state) => state.user);
  const { likes, history, searches, requests } = useLibrary();
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <div className="page-enter mx-auto max-w-xl px-4 pt-8 pb-10 sm:px-6">
      <h1 className="mb-5 text-2xl font-black tracking-tight">Sozlamalar</h1>

      <section className="flex flex-col gap-3" aria-label="Ko'rinish">
        <h2 className="text-xs font-bold uppercase tracking-wider text-ink-3">Ko&apos;rinish</h2>
        <Row title="Tungi rejim" description="Qorong'i interfeys — ko'z uchun yumshoqroq.">
          <Switch checked={theme === "dark"} onChange={(value) => toggleTheme(value ? "dark" : "light")} label="Tungi rejim" />
        </Row>
      </section>

      <section className="mt-6 flex flex-col gap-3" aria-label="Ijro">
        <h2 className="text-xs font-bold uppercase tracking-wider text-ink-3">Ijro</h2>
        <Row title="Navbat" description="Joriy navbat va ovoz saqlanadi — sahifalar almashsa ham musiqa to'xtamaydi.">
          <A href="/queue" className="text-xs font-bold text-accent hover:underline">
            Ko&apos;rish →
          </A>
        </Row>
      </section>

      <section className="mt-6 flex flex-col gap-3" aria-label="Hisob">
        <h2 className="text-xs font-bold uppercase tracking-wider text-ink-3">Hisob</h2>
        {user ? (
          <Row title={user.display_name || user.email} description="Kutubxona serverda saqlanadi va qurilmalar orasida sinxronlanadi.">
            <A href="/profile" className="text-xs font-bold text-accent hover:underline">
              Profil →
            </A>
          </Row>
        ) : (
          <Row title="Mehmon rejimida" description="Hisobsiz ham tinglash mumkin — lekin kutubxona shu qurilmada qoladi.">
            <A href="/login" className="text-xs font-bold text-accent hover:underline">
              Kirish →
            </A>
          </Row>
        )}
      </section>

      <section className="mt-6 flex flex-col gap-3" aria-label="Ma'lumot">
        <h2 className="text-xs font-bold uppercase tracking-wider text-ink-3">Ma&apos;lumotlar</h2>
        <Row title="Lokal tarix" description={`${history.length} ta tinglangan · ${Object.keys(likes).length} yoqqan · ${searches.length} qidiruv · ${requests.length} talab`}>
          <button
            type="button"
            onClick={() => {
              if (!confirmClear) {
                setConfirmClear(true);
                setTimeout(() => setConfirmClear(false), 4000);
                return;
              }
              window.localStorage.removeItem("kyum.library.v1");
              window.location.reload();
            }}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition ${confirmClear ? "bg-danger text-white" : "border border-danger/40 text-danger hover:bg-danger/10"}`}
          >
            {confirmClear ? "Rostdan?" : "Tozalash"}
          </button>
        </Row>
        <Row title="Maxfiylik" description="Tinglash tarixi va so'rovlaringiz qanday saqlanadi.">
          <A href="/privacy" className="text-xs font-bold text-accent hover:underline">
            Siyosat →
          </A>
        </Row>
      </section>

      <p className="mt-8 text-center text-[11px] text-ink-3">Kyum · v0.1</p>
    </div>
  );
}
