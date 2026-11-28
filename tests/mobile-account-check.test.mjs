import assert from "node:assert/strict";
import test from "node:test";
import { evaluateMobileAccountPrecheck, mobileAccountDecision, normalizeIndianMobile } from "../lib/mobile-phone.mjs";

test("normalizes supported Indian phone forms to the same account lookup variants", () => {
  const expected = { canonical: "+919876543210", variants: ["+919876543210", "919876543210", "9876543210"] };
  assert.deepEqual(normalizeIndianMobile("9876543210"), expected);
  assert.deepEqual(normalizeIndianMobile("919876543210"), expected);
  assert.deepEqual(normalizeIndianMobile("+919876543210"), expected);
});

test("rejects malformed and non-Indian phone values", () => {
  assert.equal(normalizeIndianMobile(""), null);
  assert.equal(normalizeIndianMobile("98765"), null);
  assert.equal(normalizeIndianMobile("+14155550123"), null);
  assert.equal(normalizeIndianMobile("98-7654-3210"), null);
});

test("returns only the mobile account eligibility contract", () => {
  assert.deepEqual(mobileAccountDecision(null), { eligible: false, code: "ACCOUNT_NOT_FOUND" });
  assert.deepEqual(mobileAccountDecision({ status: "BLOCKED" }), { eligible: false, code: "ACCOUNT_UNAVAILABLE" });
  assert.deepEqual(mobileAccountDecision({ status: "ACTIVE" }), { eligible: true });
});

test("pre-check API contract rejects invalid input before lookup", async () => {
  let rateChecks = 0;
  let lookups = 0;
  const result = await evaluateMobileAccountPrecheck({ mobile: "bad", role: "PATIENT" }, {
    consumeCheck: async () => { rateChecks += 1; return { limited: false, retryAfter: 900 }; },
    findPatient: async () => { lookups += 1; return null; },
  });
  assert.deepEqual(result, { status: 400, body: { eligible: false, code: "INVALID_MOBILE" } });
  assert.equal(rateChecks, 0);
  assert.equal(lookups, 0);
});

test("pre-check API contract applies rate limits and does not query the account", async () => {
  let lookups = 0;
  const result = await evaluateMobileAccountPrecheck({ mobile: "+919876543210", role: "PATIENT" }, {
    consumeCheck: async () => ({ limited: true, retryAfter: 120 }),
    findPatient: async () => { lookups += 1; return null; },
  });
  assert.deepEqual(result, {
    status: 429,
    headers: { "Retry-After": "120" },
    body: { eligible: false, code: "RATE_LIMITED" },
  });
  assert.equal(lookups, 0);
});

test("pre-check API contract only returns eligibility and never account data", async () => {
  const result = await evaluateMobileAccountPrecheck({ mobile: "9876543210", role: "PATIENT" }, {
    consumeCheck: async () => ({ limited: false, retryAfter: 120 }),
    findPatient: async (mobile) => {
      assert.equal(mobile, "+919876543210");
      return { status: "ACTIVE", id: "private-user-id", email: "private@example.com" };
    },
  });
  assert.deepEqual(result, { status: 200, body: { eligible: true } });
});
