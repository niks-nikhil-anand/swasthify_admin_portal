import assert from "node:assert/strict";
import test from "node:test";
import {
  formatRetryDuration,
  getAuthErrorMessage,
  parseRetryAfter,
  readAuthApiErrorBody,
} from "../lib/auth-error-utils.mjs";

test("maps supported API statuses to safe user-facing messages", () => {
  assert.equal(getAuthErrorMessage(400), "Please check your email and password.");
  assert.equal(getAuthErrorMessage(401), "Invalid email or password. Please try again.");
  assert.equal(getAuthErrorMessage(403), "Your account does not have permission to sign in.");
  assert.equal(getAuthErrorMessage(429), "Too many failed login attempts. Please try again after the indicated time.");
  assert.equal(getAuthErrorMessage(500), "Something went wrong. Please try again later.");
  assert.equal(getAuthErrorMessage(502), "Authentication service is temporarily unavailable. Please try again.");
  assert.equal(getAuthErrorMessage(503), "Our service is temporarily unavailable. Please try again later.");
});

test("stable backend codes take precedence over status fallback", () => {
  assert.equal(getAuthErrorMessage(403, "ACCOUNT_DISABLED"), "Your account has been disabled. Please contact support.");
  assert.equal(getAuthErrorMessage(500, "INVALID_CREDENTIALS"), "Invalid email or password. Please try again.");
  assert.equal(getAuthErrorMessage(502, "SERVICE_UNAVAILABLE"), "Our service is temporarily unavailable. Please try again later.");
});

test("safely parses expected, malformed, and unexpected API bodies", async () => {
  const valid = await readAuthApiErrorBody(new Response(JSON.stringify({ code: "RATE_LIMITED", error: "safe message", detail: "ignored" })));
  assert.deepEqual(valid, { code: "RATE_LIMITED", error: "safe message" });

  const malformed = await readAuthApiErrorBody(new Response("not json"));
  assert.deepEqual(malformed, {});

  const unexpected = await readAuthApiErrorBody(new Response(JSON.stringify(["unexpected"])));
  assert.deepEqual(unexpected, {});
});

test("parses Retry-After delta seconds and HTTP dates safely", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  assert.equal(parseRetryAfter("135", now), 135);
  assert.equal(parseRetryAfter("Sun, 29 Nov 2026 12:02:15 GMT", now), 135);
  assert.equal(parseRetryAfter("-1", now), null);
  assert.equal(parseRetryAfter("invalid", now), null);
  assert.equal(parseRetryAfter("999999", now), 86400);
  assert.equal(parseRetryAfter(null, now), null);
});

test("formats countdown values for alerts", () => {
  assert.equal(formatRetryDuration(45), "45s");
  assert.equal(formatRetryDuration(120), "2m");
  assert.equal(formatRetryDuration(135), "2m 15s");
});
