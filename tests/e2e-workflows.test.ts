import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  appDb,
  cleanupTracker,
  closeAllPools,
  createTracker,
  deleteCachedKeys,
  loginStaff,
  make150Answers,
  make150Questions,
  processOneNotification,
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
import { getCachedJson } from "../services/result-notification/src/cache/redis";
import { notificationRecords } from "../services/result-notification/src/schema";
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

test("E2E Candidate Workflow: register -> login -> photo -> pay -> allocate -> admit PDF/QR -> scan -> result & notifications", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);

  try {
    // Admin prepares 1 exam, 1 shift, 3 districts, 1 centre
    const districtIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const dRes = await fetch(`${platform.allocationUrl}/api/allocations/districts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ name: `E2E Cand Dist ${suffix}-${i}` }),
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
        name: `E2E Candidate Exam ${suffix}`,
        examDate: "2026-12-22",
        shifts: [{ shiftNumber: 1, shiftDate: "2026-12-22", startTime: "09:00", endTime: "12:00" }],
      }),
    });
    assert.equal(examRes.status, 201);
    const examBody = (await examRes.json()) as {
      exam: { id: string };
      shifts: Array<{ id: string }>;
    };
    const examId = examBody.exam.id;
    const shiftId = examBody.shifts[0].id;
    tracker.examIds.push(examId);
    tracker.shiftIds.push(shiftId);
    tracker.scanPairs.push({ examId, shiftId });

    const centreRes = await fetch(`${platform.allocationUrl}/api/allocations/centres`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        districtId: districtIds[0],
        code: `E2E-C-${suffix}`,
        name: "E2E Main Examination Hall",
        address: "100 Campus Road",
        groundFloorAvailable: true,
        scribeAvailable: false,
        shiftCapacities: [{ shiftId, seatCount: 10 }],
      }),
    });
    assert.equal(centreRes.status, 201);
    const centreBody = (await centreRes.json()) as { centre: { id: string } };
    tracker.centreIds.push(centreBody.centre.id);

    // 1. Candidate registers with password and preferences
    const email = `e2e-cand-${suffix}@example.com`;
    const mobile = randomIndianMobile(101);
    const prefs = districtIds.map((districtId, index) => ({
      districtId,
      rank: index + 1,
    }));
    const regRes = await fetch(`${platform.applicationUrl}/api/applicants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Aarav Sharma",
        email,
        mobile,
        dateOfBirth: "1999-05-10",
        accessibilityNeeds: "none",
        districtPreferences: prefs,
        password: "Password@123",
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = (await regRes.json()) as {
      id: number;
      candidateId: string;
      applicationId: string;
      applicationNumber: string;
    };
    tracker.applicantIds.push(regBody.id);
    tracker.candidateIds.push(regBody.candidateId);
    tracker.applicationIds.push(regBody.applicationId);
    assert.match(regBody.applicationNumber, /^PH2026-\d{6}$/);

    // 2. Candidate logs in via /api/auth/login
    const loginRes = await fetch(`${platform.applicationUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "Password@123" }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as {
      token: string;
      user: { candidateId: string; applicantId: number };
    };
    assert.equal(loginBody.user.candidateId, regBody.candidateId);
    const candidateToken = loginBody.token;

    // 3. Upload & retrieve candidate photo
    const photoBytes = Buffer.from(`photo-e2e-${suffix}`);
    const photoForm = new FormData();
    photoForm.set("photo", new Blob([photoBytes], { type: "image/png" }), "me.png");
    const uploadPhotoRes = await fetch(
      `${platform.applicationUrl}/api/applicants/${regBody.id}/photo`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${candidateToken}` },
        body: photoForm,
      },
    );
    assert.equal(uploadPhotoRes.status, 200);
    const getPhotoRes = await fetch(
      `${platform.applicationUrl}/api/applicants/${regBody.id}/photo`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(getPhotoRes.status, 200);
    assert.deepEqual(Buffer.from(await getPhotoRes.arrayBuffer()), photoBytes);

    // 4. Create ₹500 payment & simulate gateway confirmation
    const payCreateRes = await fetch(`${platform.applicationUrl}/api/payments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${candidateToken}`,
      },
      body: JSON.stringify({ applicantId: regBody.id, hasFullFeeWaiver: false }),
    });
    assert.equal(payCreateRes.status, 201);
    const gwRes = await fetch(
      `${platform.applicationUrl}/api/payments/${regBody.id}/simulate-gateway`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${candidateToken}`,
        },
        body: JSON.stringify({ scenario: "success" }),
      },
    );
    assert.equal(gwRes.status, 200);

    // 5. Sync projection -> allocate seat -> issue admit card & generate PDF
    await syncApplicationOutboxToAllocation(tracker.applicationIds, tracker);
    const allocRunId = randomUUID();
    tracker.allocationRunIds.push(allocRunId);
    const runRes = await fetch(`${platform.allocationUrl}/api/allocations/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        examId,
        runId: allocRunId,
        candidateIds: [regBody.candidateId],
      }),
    });
    assert.equal(runRes.status, 200);

    const candAllocRes = await fetch(
      `${platform.allocationUrl}/api/allocations/${regBody.candidateId}`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(candAllocRes.status, 200);
    const { allocation } = (await candAllocRes.json()) as {
      allocation: { id: string; centreId: string; shiftId: string };
    };
    assert.equal(allocation.centreId, centreBody.centre.id);

    const cardRunRes = await fetch(`${platform.allocationUrl}/api/admit-cards/runs`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ examId, priority: false }),
    });
    assert.equal(cardRunRes.status, 202);
    const cardRun = (await cardRunRes.json()) as { id: string };
    tracker.admitCardRunIds.push(cardRun.id);
    await syncAdmitCardOutboxForCandidates([regBody.candidateId], tracker);

    const cardGetRes = await fetch(
      `${platform.allocationUrl}/api/admit-cards/${regBody.candidateId}`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(cardGetRes.status, 200);
    const cardMeta = (await cardGetRes.json()) as {
      status: string;
      verificationToken: string;
    };
    assert.equal(cardMeta.status, "generated");

    const pdfRes = await fetch(
      `${platform.allocationUrl}/api/admit-cards/${regBody.candidateId}/pdf`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 4).toString("utf8"), "%PDF");

    const verifyRes = await fetch(
      `${platform.allocationUrl}/api/admit-cards/verify/${cardMeta.verificationToken}`,
    );
    assert.equal(verifyRes.status, 200);

    // 6. Scanning & scoring + publication + candidate result & notifications check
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

    const sheetForm = new FormData();
    sheetForm.set("candidateId", regBody.candidateId);
    sheetForm.set("allocationId", allocation.id);
    sheetForm.set("answers", JSON.stringify(make150Answers({ "1": "A", "2": "A", "3": "A" })));
    sheetForm.set(
      "image",
      new Blob([Buffer.from(`e2e-cand-sheet-${suffix}`)], { type: "image/png" }),
      "sheet.png",
    );
    const uploadSheetRes = await fetch(`${platform.scanningUrl}/api/scans/sheets`, {
      method: "POST",
      headers: { authorization: `Bearer ${operatorToken}` },
      body: sheetForm,
    });
    assert.equal(uploadSheetRes.status, 201);
    const { sheetId } = (await uploadSheetRes.json()) as { sheetId: string };
    tracker.sheetIds.push(sheetId);

    await syncScoringAndResultsForSheets([sheetId], tracker, { answerKeyVersion: 1 });

    // Candidate views own scan status & raw scoring result
    const scanStatusRes = await fetch(
      `${platform.scanningUrl}/api/scans/sheets/${sheetId}/status`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(scanStatusRes.status, 200);
    const rawRes = await fetch(
      `${platform.scanningUrl}/api/scans/results/${regBody.candidateId}`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(rawRes.status, 200);

    const revRes = await fetch(`${platform.resultUrl}/api/result-revisions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${controllerToken}`,
      },
      body: JSON.stringify({
        examId,
        reason: "E2E Initial Publication",
        normalizationVersion: 1,
        scheduledAt: null,
        shifts: [
          {
            shiftId,
            answerKeyVersion: 1,
            candidates: [
              {
                candidateId: regBody.candidateId,
                sheetId,
                mobile,
                dateOfBirth: "1999-05-10",
              },
            ],
          },
        ],
      }),
    });
    assert.equal(revRes.status, 201);
    const rev = (await revRes.json()) as { revisionId: string };
    tracker.revisionIds.push(rev.revisionId);
    assert.equal(
      (
        await fetch(`${platform.resultUrl}/api/result-revisions/${rev.revisionId}/publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${controllerToken}` },
        })
      ).status,
      200,
    );

    tracker.redisKeys.push(
      `result:latest:${regBody.candidateId}`,
      `result:rev:${examId}:1:${regBody.candidateId}`,
      `result:merit:${examId}:1`,
    );

    await syncNotificationsForRevisions([rev.revisionId], tracker);
    resetNotificationProviders({
      sms: {
        async send() {
          return { kind: "delivered", providerMessageId: `sms-${suffix}` };
        },
      },
    });
    await processOneNotification();

    const finalRes = await fetch(
      `${platform.resultUrl}/api/results/candidates/${regBody.candidateId}`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(finalRes.status, 200);
    const finalBody = (await finalRes.json()) as {
      results: Array<{ rawMarks: number; normalizedMarks: number; meritRank: number }>;
    };
    assert.equal(finalBody.results.length, 1);
    assert.equal(finalBody.results[0].rawMarks, 3);
    assert.equal(finalBody.results[0].meritRank, 1);

    const notifRes = await fetch(
      `${platform.resultUrl}/api/notifications/candidates/${regBody.candidateId}`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(notifRes.status, 200);
    const notifBody = (await notifRes.json()) as {
      notifications: Array<{ id: string; status: string }>;
    };
    assert.equal(notifBody.notifications.length, 1);
    assert.equal(notifBody.notifications[0].status, "delivered");

    const attemptsRes = await fetch(
      `${platform.resultUrl}/api/notifications/${notifBody.notifications[0].id}/attempts`,
      { headers: { authorization: `Bearer ${candidateToken}` } },
    );
    assert.equal(attemptsRes.status, 200);
  } finally {
    resetNotificationProviders();
    await deleteCachedKeys(tracker.redisKeys).catch(() => undefined);
    await cleanupTracker(tracker);
  }
});

test("E2E Admin/Controller Workflow & Scenario 10: batch upload -> publish rev 1 -> key v2 (3 changed + 1 dropped) -> rescore -> rev 2 explanations + Redis cache invalidation", async () => {
  const tracker = createTracker();
  const suffix = randomUUID().slice(0, 8);

  try {
    const districtIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const dRes = await fetch(`${platform.allocationUrl}/api/allocations/districts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ name: `E2E Admin Dist ${suffix}-${i}` }),
      });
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
        name: `E2E Scenario 10 Exam ${suffix}`,
        examDate: "2026-12-25",
        shifts: [{ shiftNumber: 1, shiftDate: "2026-12-25", startTime: "09:00", endTime: "12:00" }],
      }),
    });
    const examBody = (await examRes.json()) as {
      exam: { id: string };
      shifts: Array<{ id: string }>;
    };
    const examId = examBody.exam.id;
    const shiftId = examBody.shifts[0].id;
    tracker.examIds.push(examId);
    tracker.shiftIds.push(shiftId);
    tracker.scanPairs.push({ examId, shiftId });

    const cRes = await fetch(`${platform.allocationUrl}/api/allocations/centres`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        districtId: districtIds[0],
        code: `S10-${suffix}`,
        name: "Scenario 10 Hub Centre",
        address: "10 Revision Road",
        groundFloorAvailable: true,
        scribeAvailable: true,
        shiftCapacities: [{ shiftId, seatCount: 5 }],
      }),
    });
    const cBody = (await cRes.json()) as { centre: { id: string } };
    tracker.centreIds.push(cBody.centre.id);

    const prefs = districtIds.map((districtId, index) => ({
      districtId,
      rank: index + 1,
    }));

    const candidates: Array<{
      id: number;
      candidateId: string;
      applicationId: string;
      accessToken: string;
      mobile: string;
      dob: string;
    }> = [];
    for (let i = 0; i < 2; i += 1) {
      const mobile = randomIndianMobile(120 + i);
      const dob = i === 0 ? "1998-01-10" : "1999-02-20";
      const reg = await fetch(`${platform.applicationUrl}/api/applicants`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fullName: `Scenario 10 Candidate ${i + 1}`,
          email: `s10-${i}-${suffix}@example.com`,
          mobile,
          dateOfBirth: dob,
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
      candidates.push({ ...body, mobile, dob });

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
            examId,
            runId: allocRunId,
            candidateIds: tracker.candidateIds,
          }),
        })
      ).status,
      200,
    );

    const allocationIds: string[] = [];
    for (const c of candidates) {
      const aRes = await fetch(`${platform.allocationUrl}/api/allocations/${c.candidateId}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const aBody = (await aRes.json()) as { allocation: { id: string } };
      allocationIds.push(aBody.allocation.id);
    }

    // Answer key v1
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

    // Resumable batch upload of 2 sheets by operator
    const batchInit = await fetch(`${platform.scanningUrl}/api/scans/batches`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${operatorToken}`,
      },
      body: JSON.stringify({
        batchExternalRef: `E2E-BATCH-${suffix}`,
        examId,
        shiftId,
        expectedSheetCount: 2,
      }),
    });
    assert.equal(batchInit.status, 201);
    const batch = (await batchInit.json()) as { batchId: string };
    tracker.batchIds.push(batch.batchId);

    // Cand 0 answered Q1=B, Q2=C, Q3=D, Q4=C (all wrong on v1 -> -1; becomes +4 on v2!)
    // Cand 1 answered Q1=A, Q2=A, Q3=A, Q4=A (3 right + 1 blank/right -> 4 on v1; Q1..Q3 wrong on v2 + Q4 dropped = +0.25!)
    const sheetAnswers = [
      make150Answers({ "1": "B", "2": "C", "3": "D", "4": "C" }),
      make150Answers({ "1": "A", "2": "A", "3": "A", "4": "A" }),
    ];
    const sheetIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const form = new FormData();
      form.set("scanIndex", String(i + 1));
      form.set("candidateId", candidates[i].candidateId);
      form.set("allocationId", allocationIds[i]);
      form.set("answers", JSON.stringify(sheetAnswers[i]));
      form.set(
        "image",
        new Blob([Buffer.from(`s10-img-${i}-${suffix}`)], { type: "image/png" }),
        `s${i + 1}.png`,
      );
      const uRes = await fetch(`${platform.scanningUrl}/api/scans/batches/${batch.batchId}/sheets`, {
        method: "POST",
        headers: { authorization: `Bearer ${operatorToken}` },
        body: form,
      });
      assert.equal(uRes.status, 201);
      const uBody = (await uRes.json()) as { sheetId: string };
      sheetIds.push(uBody.sheetId);
      tracker.sheetIds.push(uBody.sheetId);
    }

    const completeBatchRes = await fetch(
      `${platform.scanningUrl}/api/scans/batches/${batch.batchId}/complete`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${operatorToken}` },
      },
    );
    assert.equal(completeBatchRes.status, 200);
    // Detach batch_id before end-of-test cleanup can safely delete sheetBatches
    await syncScoringAndResultsForSheets(sheetIds, tracker, { answerKeyVersion: 1 });

    // Create & publish Revision 1
    const manifestV1 = candidates.map((c, idx) => ({
      candidateId: c.candidateId,
      sheetId: sheetIds[idx],
      mobile: c.mobile,
      dateOfBirth: c.dob,
    }));
    const rev1Res = await fetch(`${platform.resultUrl}/api/result-revisions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${controllerToken}`,
      },
      body: JSON.stringify({
        examId,
        reason: "Provisional initial result release",
        normalizationVersion: 1,
        scheduledAt: null,
        shifts: [{ shiftId, answerKeyVersion: 1, candidates: manifestV1 }],
      }),
    });
    assert.equal(rev1Res.status, 201);
    const rev1 = (await rev1Res.json()) as { revisionId: string };
    tracker.revisionIds.push(rev1.revisionId);
    assert.equal(
      (
        await fetch(`${platform.resultUrl}/api/result-revisions/${rev1.revisionId}/publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${controllerToken}` },
        })
      ).status,
      200,
    );

    // Warm Redis cache for Cand 0
    tracker.redisKeys.push(
      `result:latest:${candidates[0].candidateId}`,
      `result:latest:${candidates[1].candidateId}`,
      `result:rev:${examId}:1:${candidates[0].candidateId}`,
      `result:rev:${examId}:2:${candidates[0].candidateId}`,
      `result:merit:${examId}:1`,
      `result:merit:${examId}:2`,
    );
    const v1Cand0 = (await (
      await fetch(`${platform.resultUrl}/api/results/candidates/${candidates[0].candidateId}`, {
        headers: { authorization: `Bearer ${candidates[0].accessToken}` },
      })
    ).json()) as { results: Array<{ meritRank: number; rawMarks: number }> };
    assert.equal(v1Cand0.results[0].meritRank, 2);
    assert.equal(v1Cand0.results[0].rawMarks, -1);

    // Scenario 10: Publish v2 answer key (3 changed, 1 dropped) & trigger rescore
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
            version: 2,
            questions: make150Questions([
              { questionNumber: 1, acceptedAnswers: ["B"] },
              { questionNumber: 2, acceptedAnswers: ["C"] },
              { questionNumber: 3, acceptedAnswers: ["D"] },
              { questionNumber: 4, acceptedAnswers: [], isDropped: true },
            ]),
          }),
        })
      ).status,
      201,
    );
    const rescoreRes = await fetch(
      `${platform.scanningUrl}/api/answer-keys/${examId}/${shiftId}/2/rescore`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${controllerToken}` },
      },
    );
    assert.equal(rescoreRes.status, 202);
    await syncScoringAndResultsForSheets(sheetIds, tracker, { answerKeyVersion: 2 });

    // Create & publish Revision 2
    const rev2Res = await fetch(`${platform.resultUrl}/api/result-revisions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${controllerToken}`,
      },
      body: JSON.stringify({
        examId,
        reason: "Scenario 10: 3 answer key corrections & Q4 dropped",
        normalizationVersion: 2,
        scheduledAt: null,
        shifts: [{ shiftId, answerKeyVersion: 2, candidates: manifestV1 }],
      }),
    });
    assert.equal(rev2Res.status, 201);
    const rev2 = (await rev2Res.json()) as { revisionId: string };
    tracker.revisionIds.push(rev2.revisionId);
    assert.equal(
      (
        await fetch(`${platform.resultUrl}/api/result-revisions/${rev2.revisionId}/publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${controllerToken}` },
        })
      ).status,
      200,
    );

    // Redis cache for Cand 0 invalidated on Revision 2 publication!
    assert.equal(await getCachedJson(`result:latest:${candidates[0].candidateId}`), null);

    // Cand 0 now ranks #1 with rawMarks = 4, and explanations show both revisions!
    const v2Cand0 = (await (
      await fetch(`${platform.resultUrl}/api/results/candidates/${candidates[0].candidateId}`, {
        headers: { authorization: `Bearer ${candidates[0].accessToken}` },
      })
    ).json()) as {
      results: Array<{ revisionNumber: number; meritRank: number; rawMarks: number }>;
    };
    assert.equal(v2Cand0.results[0].revisionNumber, 2);
    assert.equal(v2Cand0.results[0].meritRank, 1);
    assert.equal(v2Cand0.results[0].rawMarks, 4);

    const explRes = await fetch(
      `${platform.resultUrl}/api/results/exams/${examId}/candidates/${candidates[0].candidateId}/revisions`,
      { headers: { authorization: `Bearer ${candidates[0].accessToken}` } },
    );
    assert.equal(explRes.status, 200);
    const explBody = (await explRes.json()) as {
      revisions: Array<{ revisionNumber: number; rawMarks: number; reason: string }>;
    };
    assert.equal(explBody.revisions.length, 2);
    assert.equal(explBody.revisions[0].revisionNumber, 1);
    assert.equal(explBody.revisions[0].rawMarks, -1);
    assert.equal(explBody.revisions[1].revisionNumber, 2);
    assert.equal(explBody.revisions[1].rawMarks, 4);
    assert.match(explBody.revisions[1].reason, /Q4 dropped/);

    // Clear batch FK reference cleanly before cleanup
    await scanDb
      .update(scannedSheets)
      .set({ batchId: null, scanIndex: null })
      .where(eq(scannedSheets.batchId, batch.batchId));
  } finally {
    await deleteCachedKeys(tracker.redisKeys).catch(() => undefined);
    await cleanupTracker(tracker);
  }
});
