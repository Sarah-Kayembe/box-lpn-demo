import { NextRequest, NextResponse } from "next/server";

/*
 * When BoxTag is connected to ScanPower, every page needs a signed-in person.
 * Without a session, pages go to /login and ScanPower calls are refused.
 * The demo needs no sign-in.
 */

const TOKEN_COOKIE = "boxtag_token";

export function middleware(req: NextRequest) {
  if (process.env.NEXT_PUBLIC_BOXTAG_MODE !== "live") return NextResponse.next();
  if (req.cookies.get(TOKEN_COOKIE)?.value) return NextResponse.next();

  const { pathname, search } = req.nextUrl;
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ errors: [{ message: "Please sign in" }] }, { status: 401 });
  }
  const login = req.nextUrl.clone();
  login.pathname = "/login";
  login.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except the sign-in page, sign-in API, Next's own files and static files
  matcher: ["/((?!login|api/auth|_next/|favicon\\.ico|.*\\.(?:png|jpg|svg|ico|webp)$).*)"],
};
