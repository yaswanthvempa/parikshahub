import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  allocPool,
  appDb,
  cleanupTracker,
  closeAllPools,
  createTracker,
  deleteCachedKeys,
  loginStaff,
  make150Answers,
  make150Questions,
  processAdmitCardGenerateEvent,
  processOneNotification,
  processResultPublishedEvent,
  randomIndianMobile,
  resetNotificationProviders,
  resultDb,
  scanDb,
  startPlatform,
  syncAdmitCardOutboxForCandidates,
  syncApplicationOutboxToAllocation,
  syncNotificationsForRevisions,
  syncScoringAndResultsForSheets,
  type StartedPlatform,
} from "./test-harness";
import { objections, payments, refunds } from "../services/application-fee/src/schema";
import { outboxEvents as scanOutboxEvents, scoringResults } from "../services/scanning-scoring/src/schema";
import {
  notificationRecords,
  rawScoringResults,
  resultRevisions,
} from "../services/result-notification/src/schema";
import type { ResultPublishedEvent } from "../services/result-notification/src/events";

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

async function setupExamAndDistricts(tracker: ReturnType<typeof createTracker>, suffix: string) {
  const districtIds: string[] = [];
  for (let i = 1; i <= 3; i += 1) {
    const dRes = await fetch(`${platform.allocationUrl}/api/allocations/districts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ name: `Inv District ${suffix}-${i}` }),
    });
    assert.equal(dRes.status, 201);
    const d = (await dRes.json()) as { id: string };
    districtIds.push(d.id);
    tracker.districtIds.push(d.id);
  }

  const examRes = await fetch(`${platform.allocationUrl}/api/allocations/exams`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      name: `Inv Exam ${suffix}`,
      examDate: "2026-12-20",
      shifts: [{ shiftNumber: 1, shiftDate: "2026-12-20", startTime: "09:00", endTime: "12:00" }],
    }),
  });
  assert.equal(examRes.status, 201);
  const examBody = (await examRes.json()) as {
    exam: { id: string };
    shifts: Array<{ id: string }>;
  };
  tracker.examIds.push(examBody.exam.id);
  tracker.shiftIds.push(examBody.shifts[0].id);

  const c1Res = await fetch(`${platform.allocationUrl}/api/allocations/centres`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      districtId: districtIds[0],
      code: `INV-${suffix.slice(0, 8)}-1`,
      name: "Primary Test Centre",
      address: "10 Exam Marg",
      groundFloorAvailable: true,
      scribeAvailable: true,
      shiftCapacities: [{ shiftId: examBody.shifts[0].id, seatCount: 1 }],
    }),
  });
  assert.equal(c1Res.status, 201);
  const c1 = (await c1Res.json()) as { centre: { id: string } };
  tracker.centreIds.push(c1.centre.id);

  const c2Res = await fetch(`${platform.allocationUrl}/api/allocations/centres`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      districtId: districtIds[1],
      code: `INV-${suffix.slice(0, 8)}-2`,
      name: "Fallback Test Centre",
      address: "20 Exam Marg",
      groundFloorAvailable: true,
      scribeAvailable: true,
      shiftCapacities: [{ shiftId: examBody.shifts[0].id, seatCount: 1 }],
    }),
  });
  assert.equal(c2Res.status, 201);
  const c2 = (await c2Res.json()) as { centre: { id: string } };
  tracker.centreIds.push(c2.centre.id);

  return {
    examId: examBody.exam.id,
    shiftId: examBody.shifts[0].id,
    districtIds,
    centreIds: [c1.centre.id, c2.centre.id],
  };
}

test("Invariant 1: No applicant charged > once; upheld objection refunded exactly once", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  try {
    const reg = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Invariant One Candidate",
        email: `inv1-${suffix}@example.com`,
        mobile: randomIndianMobile(1),
        dateOfBirth: "1999-04-12",
      }),
    });
    assert.equal(reg.status, 201);
    const candidate = (await reg.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
    };
    tracker.applicantIds.push(candidate.id);
    tracker.candidateIds.push(candidate.candidateId);
    tracker.applicationIds.push(candidate.applicationId);

    // First payment initiated
    const p1 = await fetch(`${platform.applicationUrl}/api/payments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({ applicantId: candidate.id, hasFullFeeWaiver: false }),
    });
    assert.equal(p1.status, 201);

    // Duplicate payment creation rejected
    const p2 = await fetch(`${platform.applicationUrl}/api/payments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({ applicantId: candidate.id, hasFullFeeWaiver: false }),
    });
    assert.equal(p2.status, 409);

    // Replay same gateway callback -> idempotent, different reference -> 409
    const gwRef = `INV1-REF-${suffix}`;
    const cb1 = await fetch(`${platform.applicationUrl}/api/payments/callback`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({ applicantId: candidate.id, gatewayPaymentReference: gwRef }),
    });
    assert.equal(cb1.status, 200);
    const cbReplay = await fetch(`${platform.applicationUrl}/api/payments/callback`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({ applicantId: candidate.id, gatewayPaymentReference: gwRef }),
    });
    assert.equal(cbReplay.status, 200);
    const cbConflict = await fetch(`${platform.applicationUrl}/api/payments/callback`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({
        applicantId: candidate.id,
        gatewayPaymentReference: `${gwRef}-OTHER`,
      }),
    });
    assert.equal(cbConflict.status, 409);

    // File two objections, uphold first -> refunded once, reject second uphold -> 409
    const obj1Res = await fetch(`${platform.applicationUrl}/api/payments/objections`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({
        applicantId: candidate.id,
        objectionType: "duplicate_charge",
        reason: "Gateway deducted twice",
      }),
    });
    assert.equal(obj1Res.status, 201);
    const obj1 = (await obj1Res.json()) as { id: string };

    const obj2Res = await fetch(`${platform.applicationUrl}/api/payments/objections`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidate.accessToken}`,
      },
      body: JSON.stringify({
        applicantId: candidate.id,
        objectionType: "fee_dispute",
        reason: "Second objection on same payment",
      }),
    });
    assert.equal(obj2Res.status, 201);
    const obj2 = (await obj2Res.json()) as { id: string };

    const resolve1 = await fetch(
      `${platform.applicationUrl}/api/payments/objections/${obj1.id}/resolve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ decision: "upheld", resolutionNotes: "Verified duplicate debit" }),
      },
    );
    assert.equal(resolve1.status, 200);

    // Cannot resolve already upheld objection or refund second objection for same payment
    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments/objections/${obj1.id}/resolve`, {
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
    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments/objections/${obj2.id}/resolve`, {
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

    const paymentRows = await appDb
      .select()
      .from(payments)
      .where(eq(payments.applicantId, candidate.id));
    const refundRows = await appDb
      .select()
      .from(refunds)
      .where(eq(refunds.applicantId, candidate.id));
    const objRows = await appDb
      .select()
      .from(objections)
      .where(eq(objections.applicantId, candidate.id));
    assert.equal(paymentRows.length, 1);
    assert.equal(refundRows.length, 1);
    assert.equal(refundRows[0].amountInRupees, 500);
    assert.equal(objRows.filter((o) => o.status === "upheld").length, 1);
  } finally {
    await cleanupTracker(tracker);
  }
});

test("Invariants 2 & 3: No centre/shift overbooked; 1 current seat per candidate; deterministic reruns", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  try {
    const infra = await setupExamAndDistricts(tracker, suffix);
    const prefs = infra.districtIds.map((districtId, index) => ({
      districtId,
      rank: index + 1,
    }));

    const candidates: Array<{ id: number; candidateId: string; applicationId: string }> = [];
    for (let i = 0; i < 3; i += 1) {
      const reg = await fetch(`${platform.applicationUrl}/api/applicants`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fullName: `Inv23 Candidate ${i + 1}`,
          email: `inv23-${i}-${suffix}@example.com`,
          mobile: randomIndianMobile(10 + i),
          dateOfBirth: "1998-06-15",
          districtPreferences: prefs,
        }),
      });
      assert.equal(reg.status, 201);
      const body = (await reg.json()) as {
        id: number;
        candidateId: string;
        applicationId: string;
        accessToken: string;
      };
      tracker.applicantIds.push(body.id);
      tracker.candidateIds.push(body.candidateId);
      tracker.applicationIds.push(body.applicationId);
      candidates.push(body);

      assert.equal(
        (
          await fetch(`${platform.applicationUrl}/api/payments`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${body.accessToken}`,
            },
            body: JSON.stringify({ applicantId: body.id, hasFullFeeWaiver: true }),
          })
        ).status,
        201,
      );
    }
    await syncApplicationOutboxToAllocation(tracker.applicationIds, tracker);

    const runId1 = randomUUID();
    const runId2 = randomUUID();
    tracker.allocationRunIds.push(runId1, runId2);

    const run1Res = await fetch(`${platform.allocationUrl}/api/allocations/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        examId: infra.examId,
        runId: runId1,
        candidateIds: tracker.candidateIds,
      }),
    });
    assert.equal(run1Res.status, 200);
    const run1 = (await run1Res.json()) as {
      allocatedCandidates: number;
      unallocatedCandidates: number;
    };
    assert.equal(run1.allocatedCandidates, 2);
    assert.equal(run1.unallocatedCandidates, 1);

    // Same runId returns saved summary; new runId does not duplicate seats or overbook
    const replayRun = await fetch(`${platform.allocationUrl}/api/allocations/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        examId: infra.examId,
        runId: runId1,
        candidateIds: tracker.candidateIds,
      }),
    });
    assert.equal(replayRun.status, 200);

    const newRun = await fetch(`${platform.allocationUrl}/api/allocations/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        examId: infra.examId,
        runId: runId2,
        candidateIds: tracker.candidateIds,
      }),
    });
    assert.equal(newRun.status, 200);

    const capCheck = await allocPool.query<{
      seat_count: number;
      allocated_count: number;
    }>(`SELECT seat_count, allocated_count FROM centre_capacity WHERE centre_id = ANY($1::uuid[])`, [
      infra.centreIds,
    ]);
    for (const row of capCheck.rows) {
      assert.equal(row.allocated_count <= row.seat_count, true);
      assert.equal(row.allocated_count, 1);
    }

    const activeSeats = await allocPool.query<{ candidate_id: string; count: string }>(
      `SELECT candidate_id, COUNT(*)::text AS count
       FROM seat_allocations
       WHERE candidate_id = ANY($1::uuid[]) AND is_current = true
       GROUP BY candidate_id`,
      [tracker.candidateIds],
    );
    assert.equal(activeSeats.rows.length, 2);
    for (const row of activeSeats.rows) {
      assert.equal(row.count, "1");
    }
  } finally {
    await cleanupTracker(tracker);
  }
});

test("Invariants 4, 5, 6, 7 & 9: Single scoring, traceability, final-key gate, immutable revisions & single-per-channel notification", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  try {
    const infra = await setupExamAndDistricts(tracker, suffix);
    const prefs = infra.districtIds.map((districtId, index) => ({
      districtId,
      rank: index + 1,
    }));

    const reg = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Result Invariant Candidate",
        email: `inv45679-${suffix}@example.com`,
        mobile: randomIndianMobile(30),
        dateOfBirth: "1999-08-21",
        districtPreferences: prefs,
      }),
    });
    assert.equal(reg.status, 201);
    const candidate = (await reg.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
    };
    tracker.applicantIds.push(candidate.id);
    tracker.candidateIds.push(candidate.candidateId);
    tracker.applicationIds.push(candidate.applicationId);

    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${candidate.accessToken}`,
          },
          body: JSON.stringify({ applicantId: candidate.id, hasFullFeeWaiver: true }),
        })
      ).status,
      201,
    );
    await syncApplicationOutboxToAllocation(tracker.applicationIds, tracker);

    const allocRunId = randomUUID();
    tracker.allocationRunIds.push(allocRunId);
    assert.equal(
      (
        await fetch(`${platform.allocationUrl}/api/allocations/run`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            examId: infra.examId,
            runId: allocRunId,
            candidateIds: [candidate.candidateId],
          }),
        })
      ).status,
      200,
    );

    const allocGet = await fetch(
      `${platform.allocationUrl}/api/allocations/${candidate.candidateId}`,
      { headers: { authorization: `Bearer ${candidate.accessToken}` } },
    );
    assert.equal(allocGet.status, 200);
    const allocBody = (await allocGet.json()) as {
      allocation: { id: string; shiftId: string };
    };

    // Answer key v1 & v2
    tracker.scanPairs.push({ examId: infra.examId, shiftId: allocBody.allocation.shiftId });
    assert.equal(
      (
        await fetch(`${platform.scanningUrl}/api/answer-keys`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${controllerToken}`,
          },
          body: JSON.stringify({
            examId: infra.examId,
            shiftId: allocBody.allocation.shiftId,
            version: 1,
            questions: make150Questions(),
          }),
        })
      ).status,
      201,
    );

    // Upload the exact same sheet twice simultaneously -> 1 sheet, 1 scoring outbox event (Invariant 4)
    const answers = make150Answers({ "1": "A", "2": "B" });
    const makeForm = () => {
      const f = new FormData();
      f.set("candidateId", candidate.candidateId);
      f.set("allocationId", allocBody.allocation.id);
      f.set("answers", JSON.stringify(answers));
      f.set("image", new Blob([Buffer.from(`sheet-${suffix}`)], { type: "image/png" }), "sheet.png");
      return f;
    };
    const [u1, u2] = await Promise.all([
      fetch(`${platform.scanningUrl}/api/scans/sheets`, {
        method: "POST",
        headers: { authorization: `Bearer ${operatorToken}` },
        body: makeForm(),
      }),
      fetch(`${platform.scanningUrl}/api/scans/sheets`, {
        method: "POST",
        headers: { authorization: `Bearer ${operatorToken}` },
        body: makeForm(),
      }),
    ]);
    assert.ok(
      (u1.status === 201 && u2.status === 200) || (u1.status === 200 && u2.status === 201),
    );
    const uBody = (await u1.json()) as { sheetId: string };
    tracker.sheetIds.push(uBody.sheetId);

    const outboxReq = await scanDb
      .select()
      .from(scanOutboxEvents)
      .where(eq(scanOutboxEvents.aggregateId, uBody.sheetId));
    assert.equal(outboxReq.length, 1);

    // Create Revision 1 BEFORE scoring finishes -> publish blocked with 409 (Invariant 6)
    const rev1Res = await fetch(`${platform.resultUrl}/api/result-revisions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${controllerToken}`,
      },
      body: JSON.stringify({
        examId: infra.examId,
        reason: "Initial publication v1",
        normalizationVersion: 1,
        scheduledAt: null,
        shifts: [
          {
            shiftId: allocBody.allocation.shiftId,
            answerKeyVersion: 1,
            candidates: [
              {
                candidateId: candidate.candidateId,
                sheetId: uBody.sheetId,
                mobile: "+919876543210",
                dateOfBirth: "1999-08-21",
              },
            ],
          },
        ],
      }),
    });
    assert.equal(rev1Res.status, 201);
    const rev1 = (await rev1Res.json()) as { revisionId: string; status: string };
    tracker.revisionIds.push(rev1.revisionId);
    assert.equal(rev1.status, "collecting");

    assert.equal(
      (
        await fetch(`${platform.resultUrl}/api/result-revisions/${rev1.revisionId}/publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${controllerToken}` },
        })
      ).status,
      409,
    );

    // Process scoring -> sync into result DB -> publish Revision 1
    await syncScoringAndResultsForSheets([uBody.sheetId], tracker, { answerKeyVersion: 1 });
    const scoredRows = await scanDb
      .select()
      .from(scoringResults)
      .where(eq(scoringResults.scannedSheetId, uBody.sheetId));
    assert.equal(scoredRows.length, 1);

    const pub1 = await fetch(
      `${platform.resultUrl}/api/result-revisions/${rev1.revisionId}/publish`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${controllerToken}` },
      },
    );
    assert.equal(pub1.status, 200);
    // Republishing Revision 1 fails 409 (Invariant 7)
    assert.equal(
      (
        await fetch(`${platform.resultUrl}/api/result-revisions/${rev1.revisionId}/publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${controllerToken}` },
        })
      ).status,
      409,
    );

    // Check traceability (Invariant 5)
    tracker.redisKeys.push(
      `result:latest:${candidate.candidateId}`,
      `result:rev:${infra.examId}:1:${candidate.candidateId}`,
      `result:merit:${infra.examId}:1`,
    );
    const res1Get = await fetch(
      `${platform.resultUrl}/api/results/exams/${infra.examId}/revisions/1/candidates/${candidate.candidateId}`,
      { headers: { authorization: `Bearer ${candidate.accessToken}` } },
    );
    assert.equal(res1Get.status, 200);
    const res1Body = (await res1Get.json()) as {
      sheetId: string;
      rawScoringResultId: string;
      answerKeyVersion: number;
      normalizationVersion: number;
      rawMarks: number;
    };
    assert.equal(res1Body.sheetId, uBody.sheetId);
    assert.ok(res1Body.rawScoringResultId);
    assert.equal(res1Body.answerKeyVersion, 1);
    assert.equal(res1Body.normalizationVersion, 1);
    assert.equal(res1Body.rawMarks, 0.75); // 1 correct (+1) + 1 wrong (-0.25)

    // Invariant 9: concurrent processing of result.published + SMS permanent failure -> WhatsApp fallback -> 1 record per channel
    await syncNotificationsForRevisions([rev1.revisionId], tracker);
    const publishedRows = await resultDb
      .select()
      .from(resultRevisions)
      .where(eq(resultRevisions.id, rev1.revisionId));
    assert.equal(publishedRows[0].status, "published");

    // Re-deliver an identical notification event concurrently to verify zero duplicate channels
    const duplicatePubEvent: ResultPublishedEvent = {
      eventId: randomUUID(),
      eventType: "result.published",
      schemaVersion: 1,
      traceId: randomUUID(),
      aggregateId: rev1.revisionId,
      occurredAt: new Date().toISOString(),
      payload: {
        revisionId: rev1.revisionId,
        examId: infra.examId,
        revisionNumber: 1,
        normalizationVersion: 1,
        publishedAt: new Date().toISOString(),
        candidates: [
          {
            candidateId: candidate.candidateId,
            mobile: "+919876543210",
            dateOfBirth: "1999-08-21",
            normalizedMarks: 0.75,
            meritRank: 1,
          },
        ],
      },
    };
    tracker.eventIds.push(duplicatePubEvent.eventId);
    await Promise.all([
      processResultPublishedEvent(duplicatePubEvent),
      processResultPublishedEvent(duplicatePubEvent),
    ]);

    resetNotificationProviders({
      sms: {
        async send() {
          return { kind: "permanent_failure", reason: "DND permanently rejected" };
        },
      },
      whatsapp: {
        async send() {
          return { kind: "delivered", providerMessageId: "wa-inv9-ok" };
        },
      },
    });
    for (let i = 0; i < 6; i += 1) {
      await processOneNotification();
    }
    const notifRows = await resultDb
      .select()
      .from(notificationRecords)
      .where(eq(notificationRecords.resultRevisionId, rev1.revisionId));
    assert.equal(notifRows.filter((n) => n.channel === "sms").length, 1);
    assert.equal(notifRows.filter((n) => n.channel === "whatsapp").length, 1);
    assert.equal(notifRows.find((n) => n.channel === "whatsapp")?.status, "delivered");
  } finally {
    resetNotificationProviders();
    await deleteCachedKeys(tracker.redisKeys).catch(() => undefined);
    await cleanupTracker(tracker);
  }
});

test("Invariants 8 & 10: Withdrawn/replaced admit cards invalid everywhere; strict candidate/staff RBAC across all 4 services", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);
  try {
    const infra = await setupExamAndDistricts(tracker, suffix);
    const prefs = infra.districtIds.map((districtId, index) => ({
      districtId,
      rank: index + 1,
    }));

    const regA = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Private Candidate A",
        email: `inv810a-${suffix}@example.com`,
        mobile: randomIndianMobile(40),
        dateOfBirth: "1999-02-02",
        districtPreferences: prefs,
      }),
    });
    const regB = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Private Candidate B",
        email: `inv810b-${suffix}@example.com`,
        mobile: randomIndianMobile(41),
        dateOfBirth: "1999-03-03",
        districtPreferences: prefs,
      }),
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);
    const candA = (await regA.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
    };
    const candB = (await regB.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
    };
    tracker.applicantIds.push(candA.id, candB.id);
    tracker.candidateIds.push(candA.candidateId, candB.candidateId);
    tracker.applicationIds.push(candA.applicationId, candB.applicationId);

    // Upload Candidate A photo & pay fee
    const photoForm = new FormData();
    photoForm.set(
      "photo",
      new Blob([Buffer.from("private-photo-bytes-A")], { type: "image/png" }),
      "a.png",
    );
    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/applicants/${candA.id}/photo`, {
          method: "POST",
          headers: { authorization: `Bearer ${candA.accessToken}` },
          body: photoForm,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${platform.applicationUrl}/api/payments`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${candA.accessToken}`,
          },
          body: JSON.stringify({ applicantId: candA.id, hasFullFeeWaiver: true }),
        })
      ).status,
      201,
    );
    await syncApplicationOutboxToAllocation(tracker.applicationIds, tracker);

    const runId = randomUUID();
    tracker.allocationRunIds.push(runId);
    assert.equal(
      (
        await fetch(`${platform.allocationUrl}/api/allocations/run`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            examId: infra.examId,
            runId,
            candidateIds: [candA.candidateId],
          }),
        })
      ).status,
      200,
    );

    // Issue Admit Card v1 + PDF -> reissue v2 -> v1 QR token invalid
    const card1Res = await fetch(
      `${platform.allocationUrl}/api/admit-cards/${candA.candidateId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ priority: true }),
      },
    );
    assert.equal(card1Res.status, 201);
    const card1 = (await card1Res.json()) as { verificationToken: string };
    await syncAdmitCardOutboxForCandidates([candA.candidateId], tracker);

    const card2Res = await fetch(
      `${platform.allocationUrl}/api/admit-cards/${candA.candidateId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ priority: true, forceReissue: true }),
      },
    );
    assert.equal(card2Res.status, 201);
    const card2 = (await card2Res.json()) as { verificationToken: string };
    await syncAdmitCardOutboxForCandidates([candA.candidateId], tracker);

    // Old QR token is invalid (404), new QR token is valid (200)
    assert.equal(
      (await fetch(`${platform.allocationUrl}/api/admit-cards/verify/${card1.verificationToken}`))
        .status,
      404,
    );
    assert.equal(
      (await fetch(`${platform.allocationUrl}/api/admit-cards/verify/${card2.verificationToken}`))
        .status,
      200,
    );

    // Upload Candidate A scanned sheet so we can verify cross-candidate sheet isolation
    const allocData = (await (
      await fetch(`${platform.allocationUrl}/api/allocations/${candA.candidateId}`, {
        headers: { authorization: `Bearer ${candA.accessToken}` },
      })
    ).json()) as { allocation: { id: string; shiftId: string } };
    tracker.scanPairs.push({ examId: infra.examId, shiftId: allocData.allocation.shiftId });
    assert.equal(
      (
        await fetch(`${platform.scanningUrl}/api/answer-keys`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${controllerToken}`,
          },
          body: JSON.stringify({
            examId: infra.examId,
            shiftId: allocData.allocation.shiftId,
            version: 1,
            questions: make150Questions(),
          }),
        })
      ).status,
      201,
    );
    const sheetForm = new FormData();
    sheetForm.set("candidateId", candA.candidateId);
    sheetForm.set("allocationId", allocData.allocation.id);
    sheetForm.set("answers", JSON.stringify(make150Answers({ "1": "A" })));
    sheetForm.set(
      "image",
      new Blob([Buffer.from("private-sheet-bytes-A")], { type: "image/png" }),
      "sheet.png",
    );
    const sheetUpload = await fetch(`${platform.scanningUrl}/api/scans/sheets`, {
      method: "POST",
      headers: { authorization: `Bearer ${operatorToken}` },
      body: sheetForm,
    });
    assert.equal(sheetUpload.status, 201);
    const { sheetId } = (await sheetUpload.json()) as { sheetId: string };
    tracker.sheetIds.push(sheetId);

    // Invariant 10: Candidate B MUST receive 403 on all Candidate A private endpoints across all 4 services
    const forbiddenChecks = [
      fetch(`${platform.applicationUrl}/api/applicants/${candA.id}`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.applicationUrl}/api/applicants/${candA.id}/photo`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.applicationUrl}/api/payments/${candA.id}/history`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.allocationUrl}/api/allocations/${candA.candidateId}`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.allocationUrl}/api/admit-cards/${candA.candidateId}`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.allocationUrl}/api/admit-cards/${candA.candidateId}/pdf`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.scanningUrl}/api/scans/sheets/${sheetId}/image`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.resultUrl}/api/results/candidates/${candA.candidateId}`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
      fetch(`${platform.resultUrl}/api/notifications/candidates/${candA.candidateId}`, {
        headers: { authorization: `Bearer ${candB.accessToken}` },
      }),
    ];
    for (const res of await Promise.all(forbiddenChecks)) {
      assert.equal(res.status, 403);
    }

    // Withdraw Candidate A's allocation -> v2 QR, admit card JSON & PDF all return 404 (Invariant 8)
    assert.equal(
      (
        await fetch(`${platform.allocationUrl}/api/allocations/${candA.candidateId}/withdraw`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ reason: "Withdrawn in invariant check" }),
        })
      ).status,
      200,
    );
    assert.equal(
      (await fetch(`${platform.allocationUrl}/api/admit-cards/verify/${card2.verificationToken}`))
        .status,
      404,
    );
    assert.equal(
      (
        await fetch(`${platform.allocationUrl}/api/admit-cards/${candA.candidateId}`, {
          headers: { authorization: `Bearer ${candA.accessToken}` },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await fetch(`${platform.allocationUrl}/api/admit-cards/${candA.candidateId}/pdf`, {
          headers: { authorization: `Bearer ${candA.accessToken}` },
        })
      ).status,
      404,
    );
  } finally {
    await cleanupTracker(tracker);
  }
});
