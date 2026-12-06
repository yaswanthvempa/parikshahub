import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import {
  applicants,
  objections,
  outboxEvents,
  payments,
  paymentTransactions,
  refunds,
} from "../src/schema";

let server: Server;
let baseUrl: string;
const createdApplicantIds: number[] = [];
const createdApplicationIds: string[] = [];

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (createdApplicationIds.length > 0) {
    await db
      .delete(outboxEvents)
      .where(inArray(outboxEvents.aggregateId, createdApplicationIds));
  }
  if (createdApplicantIds.length > 0) {
    await db
      .delete(refunds)
      .where(inArray(refunds.applicantId, createdApplicantIds));
    await db
      .delete(objections)
      .where(inArray(objections.applicantId, createdApplicantIds));
    await db
      .delete(paymentTransactions)
      .where(inArray(paymentTransactions.applicantId, createdApplicantIds));
    await db
      .delete(payments)
      .where(inArray(payments.applicantId, createdApplicantIds));
    await db
      .delete(applicants)
      .where(inArray(applicants.id, createdApplicantIds));
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await pool.end();
});

function randomIndianMobile(): string {
  return `${Math.floor(6 + Math.random() * 4)}${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, "0")}`;
}

test("validates Indian mobile normalization, DOB, uniqueness, applicationNumber, and profile updates", async () => {
  const preflight = await fetch(`${baseUrl}/api/applicants`, {
    method: "OPTIONS",
    headers: {
      origin: "http://localhost:5173",
      "access-control-request-method": "POST",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "http://localhost:5173",
  );

  // Reject invalid mobiles
  for (const invalidMobile of ["1234567890", "5551234567", "+14155550123", "98765"]) {
    const res = await fetch(`${baseUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Invalid Mobile",
        email: `invalid-${randomUUID()}@example.test`,
        mobile: invalidMobile,
      }),
    });
    assert.equal(res.status, 400);
  }

  // Reject future / invalid DOB
  for (const badDob of ["2099-01-01", "2024-02-30", "2020-01-01"]) {
    const res = await fetch(`${baseUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Invalid DOB",
        email: `dob-${randomUUID()}@example.test`,
        mobile: `+91${randomIndianMobile()}`,
        dateOfBirth: badDob,
      }),
    });
    assert.equal(res.status, 400);
  }

  const raw10 = randomIndianMobile();
  const formattedMobile = `+91 (${raw10.slice(0, 5)})-${raw10.slice(5)}`;
  const email = `reg-${randomUUID()}@example.test`;
  const districtPreferences = [
    { districtId: randomUUID(), rank: 1 },
    { districtId: randomUUID(), rank: 2 },
    { districtId: randomUUID(), rank: 3 },
  ];

  const registration = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Asha Test",
      email,
      mobile: formattedMobile,
      dateOfBirth: "1999-05-15",
      accessibilityNeeds: "ground_floor",
      districtPreferences,
      password: "Password@123",
    }),
  });
  assert.equal(registration.status, 201);
  const created = (await registration.json()) as {
    id: number;
    candidateId: string;
    applicationId: string;
    applicationNumber: string;
    mobile: string;
    accessToken: string;
  };
  createdApplicantIds.push(created.id);
  createdApplicationIds.push(created.applicationId);

  assert.equal(created.mobile, `+91${raw10}`);
  assert.match(created.applicationNumber, /^PH2026-\d{6}$/);

  // Duplicate email rejected with 409
  const dupEmail = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Dup Email",
      email: email.toUpperCase(),
      mobile: `+91${randomIndianMobile()}`,
    }),
  });
  assert.equal(dupEmail.status, 409);

  // Duplicate mobile (formatted differently) rejected with 409
  const dupMobile = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Dup Mobile",
      email: `dup-${randomUUID()}@example.test`,
      mobile: raw10,
    }),
  });
  assert.equal(dupMobile.status, 409);

  // Profile update
  const updateRes = await fetch(`${baseUrl}/api/applicants/${created.id}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${created.accessToken}`,
    },
    body: JSON.stringify({
      fullName: "Asha Updated",
      accessibilityNeeds: "both",
    }),
  });
  assert.equal(updateRes.status, 200);
  const updated = (await updateRes.json()) as {
    fullName: string;
    accessibilityNeeds: string;
  };
  assert.equal(updated.fullName, "Asha Updated");
  assert.equal(updated.accessibilityNeeds, "both");

  // Password login
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "Password@123" }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = (await loginRes.json()) as {
    token: string;
    user: { applicationNumber: string };
  };
  assert.ok(loginBody.token);
  assert.equal(loginBody.user.applicationNumber, created.applicationNumber);
});

test("payment callback is idempotent, rejects conflicting reference, supports fail/retry, and refunds upheld objection exactly once", async () => {
  const uniqueEmail = `callback-${randomUUID()}@example.test`;
  const uniqueMobile = `+91${randomIndianMobile()}`;
  const registration = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Integration Test",
      email: uniqueEmail,
      mobile: uniqueMobile,
      password: "Secret@123",
    }),
  });
  assert.equal(registration.status, 201);
  const applicant = (await registration.json()) as {
    id: number;
    applicationId: string;
    accessToken: string;
  };
  createdApplicantIds.push(applicant.id);
  createdApplicationIds.push(applicant.applicationId);

  const paymentResponse = await fetch(`${baseUrl}/api/payments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      applicantId: applicant.id,
      hasFullFeeWaiver: false,
    }),
  });
  assert.equal(paymentResponse.status, 201);
  const payment = (await paymentResponse.json()) as {
    id: number;
    amountInRupees: number;
    status: string;
  };
  assert.equal(payment.amountInRupees, 500);
  assert.equal(payment.status, "pending");

  // Failed callback -> retry -> pending
  const failedRef = `fail-${randomUUID()}`;
  const failedCallback = await fetch(`${baseUrl}/api/payments/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      applicantId: applicant.id,
      gatewayPaymentReference: failedRef,
      outcome: "failed",
    }),
  });
  assert.equal(failedCallback.status, 200);

  const retryRes = await fetch(`${baseUrl}/api/payments/${applicant.id}/retry`, {
    method: "POST",
    headers: { authorization: `Bearer ${applicant.accessToken}` },
  });
  assert.equal(retryRes.status, 200);
  assert.equal(((await retryRes.json()) as { status: string }).status, "pending");

  // Concurrent identical success callbacks -> only one paid transition & one outbox event
  const callbackBody = {
    applicantId: applicant.id,
    gatewayPaymentReference: `test-${randomUUID()}`,
  };
  const [firstCallback, duplicateCallback] = await Promise.all([
    fetch(`${baseUrl}/api/payments/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(callbackBody),
    }),
    fetch(`${baseUrl}/api/payments/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(callbackBody),
    }),
  ]);
  assert.equal(firstCallback.status, 200);
  assert.equal(duplicateCallback.status, 200);

  const differentReference = await fetch(`${baseUrl}/api/payments/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...callbackBody,
      gatewayPaymentReference: `different-${randomUUID()}`,
    }),
  });
  assert.equal(differentReference.status, 409);

  const events = await db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.aggregateId, applicant.applicationId));
  assert.equal(events.length, 1);
  assert.equal(events[0].eventType, "fee.payment-confirmed");

  // Upheld objection refunds exactly once even under concurrent resolve calls
  const objRes = await fetch(`${baseUrl}/api/payments/objections`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${applicant.accessToken}`,
    },
    body: JSON.stringify({
      applicantId: applicant.id,
      objectionType: "duplicate_charge",
      reason: "Gateway charged twice during retry",
    }),
  });
  assert.equal(objRes.status, 201);
  const objection = (await objRes.json()) as { id: string };

  const [resolve1, resolve2] = await Promise.all([
    fetch(`${baseUrl}/api/payments/objections/${objection.id}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "upheld", notes: "Verified bank statement" }),
    }),
    fetch(`${baseUrl}/api/payments/objections/${objection.id}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "upheld", notes: "Verified bank statement" }),
    }),
  ]);
  assert.equal(resolve1.status, 200);
  assert.equal(resolve2.status, 200);

  const refundRows = await db
    .select()
    .from(refunds)
    .where(eq(refunds.applicantId, applicant.id));
  assert.equal(refundRows.length, 1);
  assert.equal(refundRows[0].amountInRupees, 500);

  const historyRes = await fetch(`${baseUrl}/api/payments/${applicant.id}/history`, {
    headers: { authorization: `Bearer ${applicant.accessToken}` },
  });
  assert.equal(historyRes.status, 200);
  const history = (await historyRes.json()) as {
    transactions: Array<{ eventType: string }>;
    refunds: Array<{ id: string }>;
  };
  assert.ok(history.transactions.length >= 5);
  assert.equal(history.refunds.length, 1);
});

test("supports full fee waiver and enforces candidate isolation (Invariant 10)", async () => {
  const res1 = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Waiver Candidate",
      email: `waiver-${randomUUID()}@example.test`,
      mobile: `+91${randomIndianMobile()}`,
      password: "Password@123",
    }),
  });
  const app1 = (await res1.json()) as {
    id: number;
    applicationId: string;
    accessToken: string;
  };
  createdApplicantIds.push(app1.id);
  createdApplicationIds.push(app1.applicationId);

  const res2 = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Other Candidate",
      email: `other-${randomUUID()}@example.test`,
      mobile: `+91${randomIndianMobile()}`,
      password: "Password@123",
    }),
  });
  const app2 = (await res2.json()) as {
    id: number;
    applicationId: string;
    accessToken: string;
  };
  createdApplicantIds.push(app2.id);
  createdApplicationIds.push(app2.applicationId);

  // Full fee waiver
  const waiverPay = await fetch(`${baseUrl}/api/payments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({ applicantId: app1.id, hasFullFeeWaiver: true }),
  });
  assert.equal(waiverPay.status, 201);
  const payBody = (await waiverPay.json()) as {
    amountInRupees: number;
    status: string;
    hasFullFeeWaiver: boolean;
  };
  assert.equal(payBody.amountInRupees, 0);
  assert.equal(payBody.status, "paid");
  assert.equal(payBody.hasFullFeeWaiver, true);

  // Candidate 2 cannot read Candidate 1's application or payment
  const forbiddenApp = await fetch(`${baseUrl}/api/applicants/${app1.id}`, {
    headers: { authorization: `Bearer ${app2.accessToken}` },
  });
  assert.equal(forbiddenApp.status, 403);

  const forbiddenPay = await fetch(`${baseUrl}/api/payments/${app1.id}`, {
    headers: { authorization: `Bearer ${app2.accessToken}` },
  });
  assert.equal(forbiddenPay.status, 403);
});

test("rejects duplicate payment creation, invalid objection/refund transitions, and enforces RBAC + photo isolation", async () => {
  const res1 = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "RBAC Photo Candidate",
      email: `rbac1-${randomUUID()}@example.test`,
      mobile: `+91${randomIndianMobile()}`,
      password: "Password@123",
    }),
  });
  assert.equal(res1.status, 201);
  const app1 = (await res1.json()) as {
    id: number;
    applicationId: string;
    accessToken: string;
  };
  createdApplicantIds.push(app1.id);
  createdApplicationIds.push(app1.applicationId);

  const res2 = await fetch(`${baseUrl}/api/applicants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Other RBAC Candidate",
      email: `rbac2-${randomUUID()}@example.test`,
      mobile: `+91${randomIndianMobile()}`,
      password: "Password@123",
    }),
  });
  assert.equal(res2.status, 201);
  const app2 = (await res2.json()) as {
    id: number;
    applicationId: string;
    accessToken: string;
  };
  createdApplicantIds.push(app2.id);
  createdApplicationIds.push(app2.applicationId);

  // Upload candidate photo for app1
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  );
  const photoUpload = await fetch(`${baseUrl}/api/applicants/${app1.id}/photo`, {
    method: "POST",
    headers: {
      "content-type": "image/png",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: pngBytes,
  });
  assert.equal(photoUpload.status, 200);

  // Create payment once; second create returns 409 (Invariant 1)
  const pay1 = await fetch(`${baseUrl}/api/payments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({ applicantId: app1.id, hasFullFeeWaiver: false }),
  });
  assert.equal(pay1.status, 201);
  const dupPay = await fetch(`${baseUrl}/api/payments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({ applicantId: app1.id, hasFullFeeWaiver: false }),
  });
  assert.equal(dupPay.status, 409);

  // Objection on pending payment rejected with 409
  const pendingObj = await fetch(`${baseUrl}/api/payments/objections`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({
      applicantId: app1.id,
      objectionType: "fee_dispute",
      reason: "Pending payment dispute",
    }),
  });
  assert.equal(pendingObj.status, 409);

  // Simulate timeout -> remains pending; then simulate duplicate -> 1 paid
  const timeoutRes = await fetch(`${baseUrl}/api/payments/simulate-gateway`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({ applicantId: app1.id, scenario: "timeout" }),
  });
  assert.equal(timeoutRes.status, 202);

  const dupSim = await fetch(`${baseUrl}/api/payments/simulate-gateway`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({
      applicantId: app1.id,
      scenario: "duplicate",
      gatewayPaymentReference: `SIM-DUP-${randomUUID()}`,
    }),
  });
  assert.equal(dupSim.status, 200);
  const dupSimBody = (await dupSim.json()) as {
    firstStatus: string;
    secondStatus: string;
  };
  assert.equal(dupSimBody.firstStatus, "processed");
  assert.equal(dupSimBody.secondStatus, "already-processed");

  // File objection, reject it (0 refunds), and verify conflicting re-resolve returns 409
  const objRes = await fetch(`${baseUrl}/api/payments/objections`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${app1.accessToken}`,
    },
    body: JSON.stringify({
      applicantId: app1.id,
      objectionType: "fee_dispute",
      reason: "Check duplicate settlement",
    }),
  });
  assert.equal(objRes.status, 201);
  const objection = (await objRes.json()) as { id: string };

  // Staff login required for staff endpoints when AUTH_REQUIRED=true
  const staffLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME ?? "admin",
      password: process.env.ADMIN_PASSWORD ?? "Admin@123",
    }),
  });
  assert.equal(staffLogin.status, 200);
  const staffToken = ((await staffLogin.json()) as { token: string }).token;

  const prevAuth = process.env.AUTH_REQUIRED;
  process.env.AUTH_REQUIRED = "true";
  try {
    // Unauthenticated rejected (401)
    const unauthPhoto = await fetch(`${baseUrl}/api/applicants/${app1.id}/photo`);
    assert.equal(unauthPhoto.status, 401);

    // Candidate 2 cannot view Candidate 1's photo, payment history, or objections (403)
    const otherPhoto = await fetch(`${baseUrl}/api/applicants/${app1.id}/photo`, {
      headers: { authorization: `Bearer ${app2.accessToken}` },
    });
    assert.equal(otherPhoto.status, 403);

    const otherHistory = await fetch(`${baseUrl}/api/payments/${app1.id}/history`, {
      headers: { authorization: `Bearer ${app2.accessToken}` },
    });
    assert.equal(otherHistory.status, 403);

    const otherObjections = await fetch(
      `${baseUrl}/api/payments/objections?applicantId=${app1.id}`,
      { headers: { authorization: `Bearer ${app2.accessToken}` } },
    );
    assert.equal(otherObjections.status, 403);

    // Candidate cannot call staff endpoints (403)
    const candList = await fetch(`${baseUrl}/api/applicants`, {
      headers: { authorization: `Bearer ${app2.accessToken}` },
    });
    assert.equal(candList.status, 403);

    const candResolve = await fetch(
      `${baseUrl}/api/payments/objections/${objection.id}/resolve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${app1.accessToken}`,
        },
        body: JSON.stringify({ decision: "upheld" }),
      },
    );
    assert.equal(candResolve.status, 403);

    // Candidate 1 CAN retrieve own photo
    const ownPhoto = await fetch(`${baseUrl}/api/applicants/${app1.id}/photo`, {
      headers: { authorization: `Bearer ${app1.accessToken}` },
    });
    assert.equal(ownPhoto.status, 200);
    assert.equal(Buffer.from(await ownPhoto.arrayBuffer()).equals(pngBytes), true);

    // Staff rejects objection -> 0 refunds, subsequent upheld fails with 409
    const rejectRes = await fetch(
      `${baseUrl}/api/payments/objections/${objection.id}/resolve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ decision: "rejected", notes: "Single settlement confirmed" }),
      },
    );
    assert.equal(rejectRes.status, 200);
    const rejectBody = (await rejectRes.json()) as { refund: unknown };
    assert.equal(rejectBody.refund, null);

    const flipDecision = await fetch(
      `${baseUrl}/api/payments/objections/${objection.id}/resolve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ decision: "upheld" }),
      },
    );
    assert.equal(flipDecision.status, 409);

    const refundRows = await db
      .select()
      .from(refunds)
      .where(eq(refunds.applicantId, app1.id));
    assert.equal(refundRows.length, 0);
  } finally {
    if (prevAuth === undefined) {
      delete process.env.AUTH_REQUIRED;
    } else {
      process.env.AUTH_REQUIRED = prevAuth;
    }
  }
});
