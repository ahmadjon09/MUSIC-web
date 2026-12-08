"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/stores/auth";

/** Sign in: one form, errors under the field they belong to. */
export default function LoginPage() {
  const router = useRouter();
  const login = useAuth((state) => state.login);
  const error = useAuth((state) => state.error);
  const clearError = useAuth((state) => state.clearError);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    clearError();
    try {
      await login(email, password);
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
      <h1 className="text-2xl font-black tracking-tight">Xush kelibsiz</h1>
      <p className="mb-5 mt-1 text-sm text-ink-3">Hisobingga kiring — kutubxonang sinxronlanadi.</p>

      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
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
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none transition focus:border-accent"
            placeholder="••••••••"
          />
        </label>

        {error && (
          <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs font-medium text-danger" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || email.length === 0 || password.length === 0}
          className="mt-1 rounded-full bg-accent px-4 py-3 text-sm font-bold text-white shadow-lg shadow-accent/30 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50"
        >
          {busy ? "Kirilmoqda…" : "Kirish"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-ink-3">
        Hisobingiz yo&apos;qmi?{" "}
        <Link href="/register" className="font-bold text-accent hover:underline">
          Ro&apos;yxatdan o&apos;ting
        </Link>
      </p>
    </div>
  );
}
