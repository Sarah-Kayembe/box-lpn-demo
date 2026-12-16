"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { IS_DEMO } from "@/lib/mode";
import { Icon } from "@/components/Icon";

/** Sign in with a ScanPower account. Only used when BoxTag is connected to ScanPower. */
export default function LoginPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}

/** Only send people back to a page inside BoxTag after signing in. */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}

function SignIn() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (IS_DEMO) router.replace("/");
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.errors?.[0]?.message ?? "Sign-in didn’t work. Try again.");
      // A full page load, so every page starts with the new session
      window.location.assign(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in didn’t work. Try again.");
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto mt-6 max-w-sm sm:mt-14">
      <h1 className="text-2xl font-bold tracking-tight">Sign in</h1>
      <p className="mt-1 text-navy-soft">Use your ScanPower username and password.</p>

      <form className="card mt-5 p-5" onSubmit={submit}>
        <label className="label" htmlFor="username">
          Username
        </label>
        <input
          id="username"
          className="input"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
          autoFocus
        />

        <label className="label mt-4" htmlFor="password">
          Password
        </label>
        <input
          id="password"
          className="input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />

        <button className="btn-accent mt-5 w-full" disabled={busy || !username.trim() || !password}>
          {busy ? "Signing in…" : "Sign in"}
          {!busy && <Icon name="arrow" />}
        </button>
        {error && (
          <p role="alert" className="mt-3 text-sm font-semibold text-red-deep">
            {error}
          </p>
        )}
      </form>

      <p className="mt-4 text-sm text-navy-soft">
        BoxTag keeps you signed in on this device until your ScanPower session ends. Your password isn’t stored.
      </p>
    </div>
  );
}
