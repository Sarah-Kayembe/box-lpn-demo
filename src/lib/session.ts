import type { NextResponse } from "next/server";

/*
 * Each person signs in with their own ScanPower account. BoxTag trades the
 * username and password for a ScanPower token once, keeps only the token (and
 * the username, to show who packed a box) in httpOnly cookies, and never
 * stores the password.
 */

export const SCANPOWER_BASE = process.env.SCANPOWER_BASE_URL ?? "https://beta.scanpower.com/api";

export const TOKEN_COOKIE = "boxtag_token";
export const USER_COOKIE = "boxtag_user";

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge,
});

/** GET /v3/auth with Basic auth. Returns the token and how long it lasts, or the reason it failed. */
export async function scanPowerSignIn(username: string, password: string) {
  const res = await fetch(`${SCANPOWER_BASE}/v3/auth`, {
    headers: { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` },
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    return { ok: false as const, status: res.status };
  }
  return { ok: true as const, token: String(body.access_token), seconds: Number(body.expires_in ?? 3600) };
}

export function setSession(res: NextResponse, token: string, username: string, seconds: number) {
  // End the session a minute before ScanPower's token runs out
  const maxAge = Math.max(60, seconds - 60);
  res.cookies.set(TOKEN_COOKIE, token, cookieOptions(maxAge));
  res.cookies.set(USER_COOKIE, username, cookieOptions(maxAge));
}

export function clearSession(res: NextResponse) {
  res.cookies.set(TOKEN_COOKIE, "", cookieOptions(0));
  res.cookies.set(USER_COOKIE, "", cookieOptions(0));
}
