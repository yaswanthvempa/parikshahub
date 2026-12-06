import assert from "node:assert/strict";
import test from "node:test";
import {
  SmsRateLimiter,
  SmsSimulator,
  WhatsAppSimulator,
} from "../src/notifications/providers";

test("SMS simulator represents the two-percent silent-failure interval", async () => {
  const silent = await new SmsSimulator(
    () => 0.019,
    new SmsRateLimiter(10, async () => undefined),
  ).send();
  const nextBand = await new SmsSimulator(
    () => 0.02,
    new SmsRateLimiter(10, async () => undefined),
  ).send();

  assert.deepEqual(silent, {
    kind: "accepted",
    willDeliver: false,
    receiptDelayMs: 3_000,
  });
  assert.equal(nextBand.kind, "temporary_failure");
});

test("SMS rate limiter spaces sends at a maximum of one hundred per second", async () => {
  const waits: number[] = [];
  const limiter = new SmsRateLimiter(10, async (milliseconds) => {
    waits.push(milliseconds);
  });

  await limiter.waitTurn();
  await limiter.waitTurn();
  await limiter.waitTurn();

  assert.equal(waits.length, 2);
  assert.ok(waits.every((milliseconds) => milliseconds > 0 && milliseconds <= 10));
});

test("WhatsApp simulator supports temporary and permanent provider failures", async () => {
  assert.equal(
    (
      await new WhatsAppSimulator(() => 0.03).send()
    ).kind,
    "temporary_failure",
  );
  assert.equal(
    (
      await new WhatsAppSimulator(() => 0.055).send()
    ).kind,
    "permanent_failure",
  );
});
