export function normalizeIndianMobile(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^\+?[0-9]{10,15}$/.test(raw)) return null;

  const digits = raw.replace(/\D/g, "");
  const national = digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits;
  if (national.length !== 10) return null;

  const canonical = `+91${national}`;
  return { canonical, variants: [canonical, `91${national}`, national] };
}

export function mobileAccountDecision(user) {
  if (!user) return { eligible: false, code: "ACCOUNT_NOT_FOUND" };
  if (user.status !== "ACTIVE") return { eligible: false, code: "ACCOUNT_UNAVAILABLE" };
  return { eligible: true };
}

export async function evaluateMobileAccountPrecheck(body, { consumeCheck, findPatient }) {
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.mobile !== "string" || body.role !== "PATIENT") {
    return { status: 400, body: { eligible: false, code: "INVALID_REQUEST" } };
  }

  const normalized = normalizeIndianMobile(body.mobile);
  if (!normalized) return { status: 400, body: { eligible: false, code: "INVALID_MOBILE" } };

  const rateLimit = await consumeCheck(normalized.canonical);
  if (rateLimit.limited) {
    return {
      status: 429,
      headers: { "Retry-After": String(rateLimit.retryAfter) },
      body: { eligible: false, code: "RATE_LIMITED" },
    };
  }

  const user = await findPatient(normalized.canonical);
  return { status: 200, body: mobileAccountDecision(user) };
}
