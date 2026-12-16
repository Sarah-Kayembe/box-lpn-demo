"use client";

/*
 * The signed-in ScanPower user, read once from /api/auth/me. Used to show who
 * is signed in and to record who packed each box.
 */

let pending: Promise<string | null> | null = null;

export function currentUsername(): Promise<string | null> {
  pending ??= fetch("/api/auth/me", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((body) => (body?.username ? String(body.username) : null))
    .catch(() => null);
  return pending;
}

/** Sends the person to sign in again, coming back to this page afterwards. */
export function goToSignIn() {
  if (typeof window === "undefined" || window.location.pathname === "/login") return;
  const here = window.location.pathname + window.location.search;
  window.location.assign(`/login${here === "/" ? "" : `?next=${encodeURIComponent(here)}`}`);
}

export async function signOut() {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  pending = null;
  window.location.assign("/login");
}
