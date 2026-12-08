"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/stores/auth";

/** Create an account. Terms are an explicit checkbox — never pre-ticked. */
export default function RegisterPage() {
  const router = useRouter();
  const register = useAuth((state) => state.register);
  const error = useAuth((state) => state.error);
  const clearError = useAuth((state) => state.clearError);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);

  const tooShort = password.length > 0 && password.length < 8;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !terms || tooShort) return;
    setBusy(true);
    clearError();
    try {
      await register(email, password, name.trim() || undefined, terms);
      void import("@/stores/library").then(({ useLibrary: lib }) => lib.getState().adoptAccount());
      router.push("/library");
    } catch {
      /* error is in the store */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-enter mx-auto flex min-h-[60vh] max-w-sm flex-col justify-center px-4 pt-8">
      <h1 className="text-2xl font-black tracking-tight">Ro&apos;yxatdan o&apos;tish</h1>
      <p className="mb-5 mt-1 text-sm text-ink-3">Bir daqiqada — kutubxona, mikslar va sozlamalar ochiladi.</p>

      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <label className="text-xs font-bold text-ink-2">
          Ism (ixtiyoriy)
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none transition focus:border-accent"
            placeholder="Sizning ismingiz"
            autoComplete="nickname"
          />
        </label>
        <label className="text-xs font-bold text-ink-2">
          Email
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none transition focus:border-accent"
            placeholder="siz@example.uz"
          />
        </label>
        <label className="text-xs font-bold text-ink-2">
          Parol
          <input
            type="password"
            required
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none transition focus:border-accent"
            placeholder="Kamida 8 belgi"
            aria-describedby="password-hint"
          />
          <span id="password-hint" className={`mt-1 block text-[11px] ${tooShort ? "text-danger" : "text-ink-3"}`}>
            {password.length === 0 ? "Kamida 8 belgi" : tooShort ? `Yana ${8 - password.length} belgi` : "Yaxshi parol"}
          </span>
        </label>

        <label className="flex items-start gap-2.5 text-xs text-ink-2">
          <input
            type="checkbox"
            checked={terms}
            onChange={(event) => setTerms(event.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
            required
          />
          <span>
            <Link href="/terms" className="font-semibold text-accent hover:underline">
              Foydalanish shartlari
            </Link>{" "}
            va{" "}
            <Link href="/privacy" className="font-semibold text-accent hover:underline">
              Maxfiylik siyosati
            </Link>
            bilan tanishdim va roziman.
          </span>
        </label>

        {error && (
          <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs font-medium text-danger" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || !terms || email.length === 0 || password.length < 8}
          className="mt-1 rounded-full bg-accent px-4 py-3 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50"
        >
          {busy ? "Yaratilmoqda…" : "Hisob yaratish"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-ink-3">
        Hisobingiz bormi?{" "}
        <Link href="/login" className="font-bold text-accent hover:underline">
          Kirish
        </Link>
      </p>
    </div>
  );
}
