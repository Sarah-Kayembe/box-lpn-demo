import { NextRequest, NextResponse } from "next/server";
import { TOKEN_COOKIE, USER_COOKIE } from "@/lib/session";

/** Who is signed in, so pages can show it and record who packed a box. */
export async function GET(req: NextRequest) {
  const username = req.cookies.get(USER_COOKIE)?.value;
  if (!req.cookies.get(TOKEN_COOKIE)?.value || !username) {
    return NextResponse.json({ errors: [{ message: "Not signed in" }] }, { status: 401 });
  }
  return NextResponse.json({ username });
}
