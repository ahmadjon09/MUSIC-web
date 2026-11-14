import { useEffect, useState, type FormEvent } from "react";
type Profile = { display_name: string; email: string; avatar: string };
export default function Account() {
  const [user, setUser] = useState<Profile | null>(null),
    [mode, setMode] = useState<"login" | "signup">("login"),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch("/api/v1/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then(setUser)
      .catch(() => {});
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    const form = new FormData(e.currentTarget);
    try {
      const r = await fetch(`/api/v1/auth/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: form.get("email"),
          password: form.get("password"),
        }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error?.message || "Please try again");
      setUser(data);
      window.dispatchEvent(new Event("auralis:account"));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Please try again");
    } finally {
      setBusy(false);
    }
  }
  if (user)
    return (
      <section className="rounded-2xl border border-line bg-surface-1 p-6">
        <img
          className="mb-4 h-24 w-24 rounded-2xl"
          src={`data:image/svg+xml,${encodeURIComponent(user.avatar)}`}
          alt="Your generated avatar"
        />
        <h2 className="text-xl font-semibold">{user.display_name}</h2>
        <p className="my-3 text-ink-2">{user.email}</p>
        <p className="mb-5 text-sm">
          Your listening activity helps shape your next mix.
        </p>
        <button
          className="rounded-full border border-line px-5 py-2"
          onClick={async () => {
            await fetch("/api/v1/auth/logout", { method: "POST" });
            setUser(null);
            window.dispatchEvent(new Event("auralis:account"));
          }}
        >
          Sign out
        </button>
      </section>
    );
  return (
    <form
      onSubmit={submit}
      className="space-y-5 rounded-2xl border border-line bg-surface-1 p-6"
    >
      <div className="flex gap-4">
        {(["login", "signup"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            className={mode === m ? "font-semibold text-ink-0" : "text-ink-2"}
            onClick={() => {
              setMode(m);
              setMessage("");
            }}
          >
            {m === "login" ? "Sign in" : "Create account"}
          </button>
        ))}
      </div>
      <label className="block text-sm">
        Email
        <input
          className="mt-2 block w-full rounded-lg border border-line bg-surface-0 p-3"
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
        />
      </label>
      <label className="block text-sm">
        Password
        <input
          className="mt-2 block w-full rounded-lg border border-line bg-surface-0 p-3"
          name="password"
          type="password"
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
          required
          minLength={10}
          maxLength={128}
        />
      </label>
      <p className="text-xs text-ink-2">
        At least 10 characters. A name and avatar are created for you. No email
        verification required.
      </p>
      {message && <p role="alert">{message}</p>}
      <button
        disabled={busy}
        className="rounded-full bg-[#e7c675] px-6 py-3 font-semibold text-[#191714]"
      >
        {busy
          ? "One moment…"
          : mode === "login"
            ? "Sign in"
            : "Start listening"}
      </button>
    </form>
  );
}
