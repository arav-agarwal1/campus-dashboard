import { expect, test } from "bun:test";
import { isRateLimited } from "./google";

test("recognizes Google's slow-down answers", () => {
  expect(isRateLimited(429, {})).toBe(true);
  expect(isRateLimited(403, { error: { message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'" } })).toBe(true);
  expect(isRateLimited(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } })).toBe(true);
  expect(isRateLimited(403, { error: { message: "Insufficient Permission" } })).toBe(false);
  expect(isRateLimited(500, {})).toBe(false);
});
