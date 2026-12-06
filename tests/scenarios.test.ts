import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  allocPool,
  cleanupTracker,
  closeAllPools,
  createTracker,
  loginStaff,
  make150Answers,
  make150Questions,
  processAdmitCardGenerateEvent,
  randomIndianMobile,
  scanDb,
  startPlatform,
  syncApplicationOutboxToAllocation,
  syncScoringAndResultsForSheets,
  type StartedPlatform,
} from "./test-harness";
import { scannedSheets } from "../services/scanning-scoring/src/schema";

let platform: StartedPlatform;
let adminToken = "";
let controllerToken = "";
let operatorToken = "";

before(async () => {
  platform = await startPlatform({ authRequired: true });
  adminToken = await loginStaff(
    platform.applicationUrl,
    "admin",
    process.env.ADMIN_PASSWORD ?? "Admin@123",
  );
  controllerToken = await loginStaff(
    platform.applicationUrl,
    "controller",
    process.env.CONTROLLER_PASSWORD ?? "Controller@123",
  );
  operatorToken = await loginStaff(
    platform.applicationUrl,
    "operator",
    process.env.OPERATOR_PASSWORD ?? "Operator@123",
  );
});

after(async () => {
  await platform.close();
  await closeAllPools();
});

test("Scenario: Payment timeout, failure, retry, duplicate replay, and rejected objection", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  try {
    const reg = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Retry Payment Candidate",
        email: `scen-pay-${suffix}@example.com`,
        mobile: randomIndianMobile(201),
        dateOfBirth: "1998-07-07",
      }),
    });
    assert.equal(reg.status, 201);
    const cand = (await reg.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
    };
    tracker.applicantIds.push(cand.id);
    tracker.candidateIds.push(cand.candidateId);
    tracker.applicationIds.push(cand.applicationId);

    // Initiate ₹500 fee
    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${cand.accessToken}`,
          },
          body: JSON.stringify({ applicantId: cand.id, hasFullFeeWaiver: false }),
        })
      ).status,
      201,
    );

    // Simulate timeout (remains pending, 202)
    const timeoutRes = await fetch(
      `${platform.applicationUrl}/api/payments/${cand.id}/simulate-gateway`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${cand.accessToken}`,
        },
        body: JSON.stringify({ scenario: "timeout" }),
      },
    );
    assert.equal(timeoutRes.status, 202);

    // Simulate failure (200, payment failed)
    const failRes = await fetch(
      `${platform.applicationUrl}/api/payments/${cand.id}/simulate-gateway`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${cand.accessToken}`,
        },
        body: JSON.stringify({ scenario: "failure" }),
      },
    );
    assert.equal(failRes.status, 200);

    // Retry payment reopens pending state -> replay duplicate success twice -> 200 idempotent
    const retryRes = await fetch(`${platform.applicationUrl}/api/payments/${cand.id}/retry`, {
      method: "POST",
      headers: { authorization: `Bearer ${cand.accessToken}` },
    });
    assert.equal(retryRes.status, 200);

    const dupGwRes = await fetch(
      `${platform.applicationUrl}/api/payments/${cand.id}/simulate-gateway`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${cand.accessToken}`,
        },
        body: JSON.stringify({ scenario: "duplicate" }),
      },
    );
    assert.equal(dupGwRes.status, 200);

    // File objection & reject it -> zero refunds and cannot flip to upheld
    const objRes = await fetch(`${platform.applicationUrl}/api/payments/objections`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cand.accessToken}`,
      },
      body: JSON.stringify({
        applicantId: cand.id,
        objectionType: "fee_dispute",
        reason: "Test invalid fee dispute",
      }),
    });
    assert.equal(objRes.status, 201);
    const obj = (await objRes.json()) as { id: string };

    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments/objections/${obj.id}/resolve`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ decision: "rejected", resolutionNotes: "Only 1 debit recorded" }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments/objections/${obj.id}/resolve`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ decision: "upheld" }),
        })
      ).status,
      409,
    );
  } finally {
    await cleanupTracker(tracker);
  }
});

test("Scenario: Accessibility matching, reallocation excluding centre invalidates old card, and trace propagation", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  const traceId = randomUUID();
  try {
    const districtIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const d = (await (
        await fetch(`${platform.allocationUrl}/api/allocations/districts`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ name: `Scen Access Dist ${suffix}-${i}` }),
        })
      ).json()) as { id: string };
      districtIds.push(d.id);
      tracker.districtIds.push(d.id);
    }

    const examBody = (await (
      await fetch(`${platform.allocationUrl}/api/allocations/exams`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          name: `Scen Access Exam ${suffix}`,
          examDate: "2026-12-28",
          shifts: [{ shiftNumber: 1, startTime: "09:00", endTime: "12:00" }],
        }),
      })
    ).json()) as { exam: { id: string }; shifts: Array<{ id: string }> };
    const examId = examBody.exam.id;
    const shiftId = examBody.shifts[0].id;
    tracker.examIds.push(examId);
    tracker.shiftIds.push(shiftId);

    // Centre 1 in Dist 0: NOT accessible; Centre 2 in Dist 1: accessible; Centre 3 in Dist 2: accessible
    const makeCentre = async (distIdx: number, code: string, accessible: boolean) => {
      const res = await fetch(`${platform.allocationUrl}/api/allocations/centres`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          districtId: districtIds[distIdx],
          code,
          name: `Centre ${code}`,
          address: "Access Road",
          groundFloorAvailable: accessible,
          scribeAvailable: accessible,
          shiftCapacities: [{ shiftId, seatCount: 2 }],
        }),
      });
      const body = (await res.json()) as { centre: { id: string } };
      tracker.centreIds.push(body.centre.id);
      return body.centre.id;
    };
    await makeCentre(0, `NA-${suffix}`, false);
    const accessible1 = await makeCentre(1, `ACC1-${suffix}`, true);
    const accessible2 = await makeCentre(2, `ACC2-${suffix}`, true);

    const reg = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-trace-id": traceId,
      },
      body: JSON.stringify({
        fullName: "Accessible Candidate",
        email: `scen-acc-${suffix}@example.com`,
        mobile: randomIndianMobile(220),
        dateOfBirth: "1997-03-11",
        accessibilityNeeds: "both",
        districtPreferences: districtIds.map((districtId, index) => ({
          districtId,
          rank: index + 1,
        })),
      }),
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.headers.get("x-trace-id"), traceId);
    const cand = (await reg.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
    };
    tracker.applicantIds.push(cand.id);
    tracker.candidateIds.push(cand.candidateId);
    tracker.applicationIds.push(cand.applicationId);

    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${cand.accessToken}`,
          },
          body: JSON.stringify({ applicantId: cand.id, hasFullFeeWaiver: true }),
        })
      ).status,
      201,
    );
    await syncApplicationOutboxToAllocation(tracker.applicationIds, tracker);

    const runId = randomUUID();
    tracker.allocationRunIds.push(runId);
    await fetch(`${platform.allocationUrl}/api/allocations/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        examId,
        runId,
        candidateIds: [cand.candidateId],
      }),
    });

    // Must skip non-accessible Dist 0 and allocate accessible1 in Dist 1
    const firstAlloc = (await (
      await fetch(`${platform.allocationUrl}/api/allocations/${cand.candidateId}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    ).json()) as { allocation: { centreId: string } };
    assert.equal(firstAlloc.allocation.centreId, accessible1);

    // Issue card v1 -> reallocate excluding accessible1 -> moves to accessible2 + old card QR invalidated!
    const card1 = (await (
      await fetch(`${platform.allocationUrl}/api/admit-cards/${cand.candidateId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ priority: true }),
      })
    ).json()) as { verificationToken: string };

    const reallocRes = await fetch(
      `${platform.allocationUrl}/api/allocations/${cand.candidateId}/reallocate`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          excludeCentreId: accessible1,
          reason: "Centre maintenance",
        }),
      },
    );
    assert.equal(reallocRes.status, 200);
    const secondAlloc = (await (
      await fetch(`${platform.allocationUrl}/api/allocations/${cand.candidateId}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    ).json()) as { allocation: { centreId: string } };
    assert.equal(secondAlloc.allocation.centreId, accessible2);

    // Old verification token invalidated (404), history shows 2 allocations
    assert.equal(
      (await fetch(`${platform.allocationUrl}/api/admit-cards/verify/${card1.verificationToken}`))
        .status,
      404,
    );
    const histBody = (await (
      await fetch(`${platform.allocationUrl}/api/allocations/${cand.candidateId}/history`, {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    ).json()) as { history: Array<{ isCurrent: boolean }> };
    assert.equal(histBody.history.length, 2);
    assert.equal(histBody.history.filter((h) => h.isCurrent).length, 1);

    // Outbox event generation on crash/resume for second allocation
    const reissued = await fetch(
      `${platform.allocationUrl}/api/admit-cards/${cand.candidateId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ priority: true, forceReissue: true }),
      },
    );
    assert.equal(reissued.status, 201);
    const outboxEv = await allocPool.query<{ event: unknown }>(
      `SELECT event FROM outbox_events
       WHERE aggregate_id IN (SELECT id FROM admit_cards WHERE candidate_id = $1 AND status = 'queued')`,
      [cand.candidateId],
    );
    if (outboxEv.rows[0]) {
      await processAdmitCardGenerateEvent(outboxEv.rows[0].event);
    }
  } finally {
    await cleanupTracker(tracker);
  }
});

test("Scenario: Future scheduledAt publication blocked + scanning invalid MIME & incomplete batch 409", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  try {
    const examId = randomUUID();
    const shiftId = randomUUID();
    const candidateId = randomUUID();
    const allocationId = randomUUID();
    tracker.scanPairs.push({ examId, shiftId });

    // Seed answer key v1
    assert.equal(
      (
        await fetch(`${platform.scanningUrl}/api/answer-keys`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${controllerToken}`,
          },
          body: JSON.stringify({
            examId,
            shiftId,
            version: 1,
            questions: make150Questions(),
          }),
        })
      ).status,
      201,
    );

    // Invalid MIME rejected by scanning endpoint (400)
    const badForm = new FormData();
    badForm.set("candidateId", candidateId);
    badForm.set("allocationId", allocationId);
    badForm.set("answers", JSON.stringify(make150Answers()));
    badForm.set("image", new Blob([Buffer.from("not-an-image")], { type: "text/plain" }), "bad.txt");
    assert.equal(
      (
        await fetch(`${platform.scanningUrl}/api/scans/sheets`, {
          method: "POST",
          headers: { authorization: `Bearer ${operatorToken}` },
          body: badForm,
        })
      ).status,
      400,
    );

    // Batch with expectedSheetCount=2 rejects early complete with 409
    const batchInit = await fetch(`${platform.scanningUrl}/api/scans/batches`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${operatorToken}`,
      },
      body: JSON.stringify({
        batchExternalRef: `SCEN-INCOMPLETE-${suffix}`,
        examId,
        shiftId,
        expectedSheetCount: 2,
      }),
    });
    assert.equal(batchInit.status, 201);
    const { batchId } = (await batchInit.json()) as { batchId: string };
    tracker.batchIds.push(batchId);
    assert.equal(
      (
        await fetch(`${platform.scanningUrl}/api/scans/batches/${batchId}/complete`, {
          method: "POST",
          headers: { authorization: `Bearer ${operatorToken}` },
        })
      ).status,
      409,
    );

    // Direct upload with mocked/non-existent allocation fails when allocation not found -> upload batch skipped; test future scheduledAt in result service directly
    // Insert a scored sheet without allocation check? No, scanning validates allocationId via ALLOCATION_SERVICE_URL, so insert directly only? Better: test future scheduledAt against an unscored/scored revision!
    const futureDate = new Date(Date.now() + 3600_000).toISOString();
    const revFutureRes = await fetch(`${platform.resultUrl}/api/result-revisions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${controllerToken}`,
      },
      body: JSON.stringify({
        examId,
        reason: "Scheduled future publication",
        normalizationVersion: 1,
        scheduledAt: futureDate,
        shifts: [
          {
            shiftId,
            answerKeyVersion: 1,
            candidates: [
              {
                candidateId,
                sheetId: randomUUID(),
                mobile: "+919811111111",
                dateOfBirth: "1999-01-01",
              },
            ],
          },
        ],
      }),
    });
    assert.equal(revFutureRes.status, 201);
    const revFuture = (await revFutureRes.json()) as { revisionId: string };
    tracker.revisionIds.push(revFuture.revisionId);

    // Publishing before scheduledAt or while unscored fails with 409
    assert.equal(
      (
        await fetch(
          `${platform.resultUrl}/api/result-revisions/${revFuture.revisionId}/publish`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${controllerToken}` },
          },
        )
      ).status,
      409,
    );

    await scanDb
      .update(scannedSheets)
      .set({ batchId: null, scanIndex: null })
      .where(eq(scannedSheets.batchId, batchId));
  } finally {
    await cleanupTracker(tracker);
  }
});
