import { test } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, clientAddress } from "./rateLimit.js";

test("each visitor has their own limit, which resets when the window ends", () => {
  let time = 1000;
  const check = createRateLimiter(2, 60_000, () => time);
  assert.deepEqual([check("a"), check("a"), check("a"), check("b")], [0, 0, 60, 0]);
  time += 45_500;
  assert.equal(check("a"), 15);
  time += 14_500;
  assert.equal(check("a"), 0);
});

test("a limit of 0 means unlimited", () => {
  const check = createRateLimiter(0);
  for (let i = 0; i < 1000; i++) assert.equal(check("a"), 0);
});

test("X-Forwarded-For counts only behind a proxy, and only its last entry", () => {
  const req = { headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4" }, socket: { remoteAddress: "10.0.0.1" } };
  assert.equal(clientAddress(req, true), "1.2.3.4");
  assert.equal(clientAddress(req, false), "10.0.0.1");
  assert.equal(clientAddress({ ...req, headers: {} }, true), "10.0.0.1");
});
