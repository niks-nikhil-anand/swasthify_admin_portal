export function normalizeIndianMobile(value: string): { canonical: string; variants: string[] } | null;
export function mobileAccountDecision(user: { status: string } | null):
  | { eligible: false; code: "ACCOUNT_NOT_FOUND" | "ACCOUNT_UNAVAILABLE" }
  | { eligible: true };
export function evaluateMobileAccountPrecheck(
  body: unknown,
  dependencies: {
    consumeCheck: (canonicalMobile: string) => Promise<{ limited: boolean; retryAfter: number }>;
    findPatient: (canonicalMobile: string) => Promise<{ status: string } | null>;
  },
): Promise<{ status: number; body: Record<string, unknown>; headers?: Record<string, string> }>;
