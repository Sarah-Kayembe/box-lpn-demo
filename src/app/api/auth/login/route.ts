import { NextRequest, NextResponse } from "next/server";
import { scanPowerSignIn, setSession } from "@/lib/session";

/** POST { username, password }: signs in to ScanPower and starts a BoxTag session. */
export async function POST(req: NextRequest) {
  if (process.env.NEXT_PUBLIC_BOXTAG_MODE !== "live") {
    return NextResponse.json({ errors: [{ message: "Sign-in is only used when BoxTag is connected to ScanPower" }] }, { status: 404 });
  }
  const { username, password } = await req.json().catch(() => ({}));
  if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
    return NextResponse.json({ errors: [{ message: "Enter your ScanPower username and password." }] }, { status: 400 });
  }

  try {
    const result = await scanPowerSignIn(username.trim(), password);
    if (!result.ok) {
      const message =
        result.status === 401 || result.status === 403
          ? "That username and password didn’t work. Use the same ones you use for ScanPower."
          : `ScanPower couldn’t sign you in right now (status ${result.status}). Try again in a minute.`;
      return NextResponse.json({ errors: [{ message }] }, { status: 401 });
    }
    const res = NextResponse.json({ username: username.trim() });
    setSession(res, result.token, username.trim(), result.seconds);
    return res;
  } catch {
    return NextResponse.json({ errors: [{ message: "ScanPower couldn’t be reached. Check your connection and try again." }] }, { status: 502 });
  }
}
