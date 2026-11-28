import { NextRequest, NextResponse } from "next/server";
import { createHmac, randomUUID } from "node:crypto";
import { findPatientByMobile } from "@/lib/mobile-account-lookup";
import { evaluateMobileAccountPrecheck, normalizeIndianMobile } from "@/lib/mobile-phone.mjs";
import { db } from "@/lib/db";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_CHECKS = 10;

function hash(value: string) {
  const secret = process.env.JWT_SECRET || "mobile-account-check-rate-limit-key";
  return createHmac("sha256", secret).update(value).digest("hex");
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  try {
    const body = await req.json().catch(() => null);
    const now = new Date();
    const windowStart = new Date(Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS);
    const windowEnd = new Date(windowStart.getTime() + WINDOW_MS);
    const forwardedFor = req.headers.get("x-forwarded-for") || "";
    const ip = req.headers.get("x-real-ip") || forwardedFor.split(",")[0].trim() || "unknown";
    const result = await evaluateMobileAccountPrecheck(body, {
      consumeCheck: async (canonicalMobile) => {
        const keys = [hash(`mobile:${canonicalMobile}`), hash(`ip:${ip}`)];
        const rows = await db.$queryRaw<Array<{ attempts: number }>>`
          INSERT INTO "auth_rate_limits" ("key", "window_start", "attempts")
          SELECT candidate.key, ${windowStart}, 1 FROM unnest(${keys}::text[]) AS candidate(key)
          ON CONFLICT ("key") DO UPDATE SET
            "attempts" = CASE WHEN "auth_rate_limits"."window_start" = EXCLUDED."window_start"
              THEN "auth_rate_limits"."attempts" + 1 ELSE 1 END,
            "window_start" = EXCLUDED."window_start"
          RETURNING "attempts"
        `;
        return {
          limited: rows.some((row) => Number(row.attempts) > MAX_CHECKS),
          retryAfter: Math.max(1, Math.ceil((windowEnd.getTime() - now.getTime()) / 1000)),
        };
      },
      findPatient: findPatientByMobile,
    });

    return NextResponse.json(result.body, {
      status: result.status,
      headers: { ...result.headers, "x-request-id": requestId },
    });
  } catch (error) {
    console.error("Mobile account pre-check failed", {
      requestId,
      code: typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "unknown",
    });
    return NextResponse.json(
      { eligible: false, code: "SERVICE_UNAVAILABLE", requestId },
      { status: 503, headers: { "x-request-id": requestId } },
    );
  }
}
