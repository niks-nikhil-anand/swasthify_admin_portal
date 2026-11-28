import { NextResponse } from "next/server";
import { cleanupAuthRateLimitRows } from "@/lib/auth-rate-limit";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Worker authentication is not configured" }, { status: 503 });
  }

  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await cleanupAuthRateLimitRows();
    return NextResponse.json({ message: "Auth rate-limit cleanup completed" });
  } catch (error) {
    console.error("[AUTH_RATE_LIMIT_CLEANUP]", {
      name: error instanceof Error ? error.name : "UnknownError",
      code: error && typeof error === "object" && "code" in error ? error.code : undefined,
    });
    return NextResponse.json({ error: "Auth rate-limit cleanup failed" }, { status: 500 });
  }
}
