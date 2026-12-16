import { NextRequest, NextResponse } from "next/server";
import { clearSession, SCANPOWER_BASE as BASE, TOKEN_COOKIE } from "@/lib/session";

/*
 * Server-side proxy to the ScanPower API, used in live mode only.
 * Each request uses the signed-in person's own ScanPower token, kept in an
 * httpOnly cookie (see src/lib/session.ts). Without one the request is refused.
 *
 * Env: SCANPOWER_BASE_URL (default https://beta.scanpower.com/api)
 */

const ALLOWED = [/^v3\/inventory$/, /^v3\/location$/, /^v3\/location\/[^/]+\/items$/, /^v3\/location\/items$/, /^v3\/location\/transfer$/, /^v3\/pack-template$/, /^v3\/pack-template\/[^/]+\/items$/, /^v3\/az-shipment$/, /^v3\/az-box(\/items)?$/, /^v3\/az-box\/\d+$/, /^v3\/purchase-order$/, /^v3\/purchase-order\/[^/]+\/items$/];

async function forward(req: NextRequest, path: string[]) {
  if (process.env.NEXT_PUBLIC_BOXTAG_MODE !== "live") {
    return NextResponse.json({ errors: [{ message: "Live mode is off" }] }, { status: 404 });
  }
  const joined = path.join("/");
  if (!ALLOWED.some((rule) => rule.test(joined))) {
    return NextResponse.json({ errors: [{ message: "Path not allowed" }] }, { status: 403 });
  }
  // Deleting is allowed for one thing only: a single shipment box
  if (req.method === "DELETE" && !/^v3\/az-box\/\d+$/.test(joined)) {
    return NextResponse.json({ errors: [{ message: "Delete not allowed here" }] }, { status: 403 });
  }

  const token = req.cookies.get(TOKEN_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ errors: [{ message: "Please sign in" }] }, { status: 401 });
  }

  try {
    const url = `${BASE}/${joined}${req.nextUrl.search}`;
    const res = await fetch(url, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: req.method === "GET" || req.method === "DELETE" ? undefined : await req.text(),
      cache: "no-store",
    });
    const text = await res.text();
    if (res.status === 401) {
      // The token has expired or was revoked: end the session so the person signs in again
      const out = NextResponse.json({ errors: [{ message: "Please sign in" }] }, { status: 401 });
      clearSession(out);
      return out;
    }
    return new NextResponse(text, {
      status: res.status,
      headers: { "Content-Type": res.headers.get("Content-Type") ?? "application/json" },
    });
  } catch (error) {
    return NextResponse.json(
      { errors: [{ message: error instanceof Error ? error.message : "Request failed" }] },
      { status: 502 },
    );
  }
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
export async function POST(req: NextRequest, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
export async function PATCH(req: NextRequest, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
export async function DELETE(req: NextRequest, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
