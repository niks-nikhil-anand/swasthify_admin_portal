import { createHmac } from "node:crypto";
import { db } from "@/lib/db";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const KEY_SECRET = process.env.JWT_SECRET || "auth-rate-limit-key";

function hashKey(value) {
  return createHmac("sha256", KEY_SECRET).update(value).digest("hex");
}

function hashIp(value) {
  return createHmac("sha256", KEY_SECRET).update(value).digest("hex");
}

export async function checkLoginRateLimit({ identifier, ip }) {
  const now = new Date();
  const windowStart = new Date(Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS);
  const windowEnd = new Date(windowStart.getTime() + WINDOW_MS);
  const identifierHash = hashKey(identifier.trim().toLowerCase());
  const ipHash = hashIp(ip || "unknown");
  // Apply the ceiling to each dimension, so rotating either the account or IP
  // does not bypass the other dimension's independent attempt count.
  const keys = [hashKey(`identifier:${identifierHash}`), hashKey(`ip:${ipHash}`)];

  const rows = await db.$queryRaw`
    SELECT "key", "attempts"
    FROM "auth_rate_limits"
    WHERE "key" IN (${keys[0]}, ${keys[1]}) AND "window_start" = ${windowStart}
  `;
  const retryAfter = Math.max(1, Math.ceil((windowEnd.getTime() - now.getTime()) / 1000));
  return { limited: rows.some((row) => Number(row.attempts) >= MAX_ATTEMPTS), retryAfter, keys, windowStart };
}

export async function recordFailedLogin({ keys, windowStart }) {
  await db.$executeRaw`
    INSERT INTO "auth_rate_limits" ("key", "window_start", "attempts")
    SELECT candidate.key, ${windowStart}, 1 FROM unnest(${keys}::text[]) AS candidate(key)
    ON CONFLICT ("key") DO UPDATE
      SET "attempts" = CASE
        WHEN "auth_rate_limits"."window_start" = EXCLUDED."window_start"
          THEN "auth_rate_limits"."attempts" + 1
        ELSE 1
      END,
      "window_start" = EXCLUDED."window_start"
  `;
}

export async function cleanupAuthRateLimitRows() {
  const cutoff = new Date(Date.now() - WINDOW_MS * 2);
  await db.$executeRaw`DELETE FROM "auth_rate_limits" WHERE "window_start" < ${cutoff}`;
}

export async function clearLoginRateLimit({ identifier }) {
  const identifierHash = hashKey(identifier.trim().toLowerCase());
  const key = hashKey(`identifier:${identifierHash}`);
  await db.$executeRaw`DELETE FROM "auth_rate_limits" WHERE "key" = ${key}`;
}
