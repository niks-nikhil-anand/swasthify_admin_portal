import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const debugSecret = process.env.DEBUG_SECRET;

  if (process.env.NODE_ENV !== "production" || !debugSecret) {
    return NextResponse.json({ error: "Disabled" }, { status: 404 });
  }

  const authorization = request.headers.get("authorization") ?? "";
  const suppliedToken = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
  const expected = Buffer.from(debugSecret);
  const supplied = Buffer.from(suppliedToken);
  const authorized =
    supplied.length === expected.length && timingSafeEqual(supplied, expected);

  if (!authorized) {
    return NextResponse.json(
      { error: "Unauthorized" },
      {
        status: 401,
        headers: { "WWW-Authenticate": "Bearer" },
      },
    );
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return NextResponse.json({ error: "DATABASE_URL missing" }, { status: 500 });
  }

  try {
    const url = new URL(databaseUrl);
    const hostname = url.hostname;

    return NextResponse.json({
      provider: hostname.includes("neon.tech") ? "Neon" : "Other / Unknown",
      hostname,
      database: decodeURIComponent(url.pathname.replace(/^\//, "")),
      neonProjectId: hostname.match(/^(ep-[^.]+)/)?.[1] ?? null,
    });
  } catch {
    return NextResponse.json({ error: "Invalid database URL" }, { status: 500 });
  }
}
