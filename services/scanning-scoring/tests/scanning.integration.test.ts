import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { ensureBucket } from "../src/storage/s3";
import { db } from "../src/db";
import {
  createScoringChannel,
  publishConfirmed,
} from "../src/messaging/rabbit";
import { answerKeys, outboxEvents, scannedSheets, sheetBatches } from "../src/schema";
import { uploadScannedSheet } from "../src/services/sheet-upload.service";
import { validateAnswerKeyQuestions } from "../src/services/answer-key.service";
import { handleScoringDelivery } from "../src/worker/scoring-worker";
import {
  cleanupFixture,
  makeAnswers,
  makeQuestions,
  seedAnswerKey,
  startTestEnvironment,
  type SheetFixture,
} from "./test-support";

let environment: Awaited<ReturnType<typeof startTestEnvironment>>;
const fixtures: SheetFixture[] = [];

before(async () => {
  await ensureBucket();
  environment = await startTestEnvironment();
});

after(async () => {
  for (const fixture of fixtures) {
    await cleanupFixture(fixture);
  }
  await environment.close();
});

function makeUploadForm(input: {
  candidateId: string;
  allocationId: string;
  answers: Record<string, string | null>;
}): FormData {
  const form = new FormData();
  form.set("candidateId", input.candidateId);
  form.set("allocationId", input.allocationId);
  form.set("answers", JSON.stringify(input.answers));
  form.set(
    "image",
    new Blob([Buffer.from("integration-test-scanned-sheet")], {
      type: "image/png",
    }),
    "answer-sheet.png",
  );
  return form;
}

async function postSheet(
  candidateId: string,
  allocationId: string,
  answers: Record<string, string | null>,
): Promise<Response> {
  return fetch(`${environment.apiUrl}/api/scans/sheets`, {
    method: "POST",
    body: makeUploadForm({ candidateId, allocationId, answers }),
  });
}

test("uploads an image, stores its metadata, and does not enqueue a duplicate", async () => {
  const fixture = {
    candidateId: randomUUID(),
    allocationId: randomUUID(),
    examId: randomUUID(),
    shiftId: randomUUID(),
    traceId: randomUUID(),
  };
  await seedAnswerKey(fixture);
  environment.addAllocation({
    id: fixture.allocationId,
    candidateId: fixture.candidateId,
    shiftId: fixture.shiftId,
  });

  const answers = makeAnswers();
  const firstResponse = await postSheet(
    fixture.candidateId,
    fixture.allocationId,
    answers,
  );
  assert.equal(firstResponse.status, 201);
  const firstResult = (await firstResponse.json()) as {
    sheetId: string;
    uploadStatus: string;
  };
  fixtures.push({ ...fixture, sheetId: firstResult.sheetId });
  assert.equal(firstResult.uploadStatus, "uploaded");

  const duplicateResponse = await postSheet(
    fixture.candidateId,
    fixture.allocationId,
    answers,
  );
  assert.equal(duplicateResponse.status, 200);
  const duplicate = (await duplicateResponse.json()) as {
    sheetId: string;
    duplicate: boolean;
  };
  assert.equal(duplicate.sheetId, firstResult.sheetId);
  assert.equal(duplicate.duplicate, true);

  const [sheet] = await db
    .select()
    .from(scannedSheets)
    .where(eq(scannedSheets.id, firstResult.sheetId));
  assert.ok(sheet?.objectStorageKey);
  const outbox = await db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateId, firstResult.sheetId),
        eq(outboxEvents.eventType, "sheet.score-requested"),
      ),
    );
  assert.equal(outbox.length, 1);
  const scoreRequestedEvent = outbox[0].event;
  await db
    .update(outboxEvents)
    .set({ publishedAt: new Date() })
    .where(
      and(
        eq(outboxEvents.aggregateId, firstResult.sheetId),
        eq(outboxEvents.eventType, "sheet.score-requested"),
      ),
    );
  const isolatedQueue = `test.sheet.score.${randomUUID()}`;

  const broker = await createScoringChannel();
  try {
    await broker.channel.assertQueue(isolatedQueue, {
      durable: false,
      autoDelete: true,
    });
    await publishConfirmed(
      broker.channel,
      isolatedQueue,
      Buffer.from(JSON.stringify(scoreRequestedEvent)),
    );
    const message = await broker.channel.get(isolatedQueue, { noAck: false });
    assert.ok(message);
    const deliveredEvent = JSON.parse(message.content.toString("utf8")) as {
      aggregateId: string;
    };
    assert.equal(deliveredEvent.aggregateId, firstResult.sheetId);
    await handleScoringDelivery(
      {
        ack: (delivery) => broker.channel.ack(delivery),
        publish: (queue, content, headers) =>
          publishConfirmed(broker.channel, queue, content, headers),
      },
      message,
    );
    const processed = await fetch(
      `${environment.apiUrl}/api/scans/sheets/${firstResult.sheetId}/status`,
    );
    assert.equal(processed.status, 200);
    const status = (await processed.json()) as { uploadStatus: string };
    assert.equal(status.uploadStatus, "processed");
    const resultsResponse = await fetch(
      `${environment.apiUrl}/api/scans/results/${fixture.candidateId}`,
    );
    assert.equal(resultsResponse.status, 200);
    const results = (await resultsResponse.json()) as {
      results: Array<{ correctCount: number; rawMarks: number }>;
    };
    assert.equal(results.results.length, 1);
    assert.equal(results.results[0].correctCount, 0);
    assert.equal(results.results[0].rawMarks, 0);
  } finally {
    await broker.channel.deleteQueue(isolatedQueue);
    await broker.channel.close();
    await broker.connection.close();
  }
});

test("retries an interrupted upload and creates one scoring event", async () => {
  const fixture = {
    candidateId: randomUUID(),
    allocationId: randomUUID(),
    examId: randomUUID(),
    shiftId: randomUUID(),
    traceId: randomUUID(),
  };
  await seedAnswerKey(fixture);
  let shouldFail = true;
  const input = {
    ...fixture,
    answers: makeAnswers(),
    image: { buffer: Buffer.from("retryable image"), mimetype: "image/png" },
  };
  await assert.rejects(
    uploadScannedSheet(input, {
      validateAllocation: async () => ({ shiftId: fixture.shiftId }),
      storeImage: async () => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("temporary object storage failure");
        }
      },
    }),
    /temporary object storage failure/,
  );

  const retryResult = await uploadScannedSheet(input, {
    validateAllocation: async () => ({ shiftId: fixture.shiftId }),
    storeImage: async () => undefined,
  });
  assert.equal(retryResult.duplicate, false);
  const outbox = await db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.aggregateId, retryResult.sheetId));
  assert.equal(outbox.length, 1);
  fixtures.push({ ...fixture, sheetId: retryResult.sheetId });
});

test("creates and retrieves a versioned answer key without overwriting it", async () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const questions = makeQuestions([
    { questionNumber: 1, acceptedAnswers: ["A", "B"] },
    { questionNumber: 2, acceptedAnswers: [], isDropped: true },
  ]);
  const create = () =>
    fetch(`${environment.apiUrl}/api/answer-keys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ examId, shiftId, version: 1, questions }),
    });

  const created = await create();
  assert.equal(created.status, 201);
  const duplicate = await create();
  assert.equal(duplicate.status, 409);

  const retrieved = await fetch(
    `${environment.apiUrl}/api/answer-keys/${examId}/${shiftId}/1`,
  );
  assert.equal(retrieved.status, 200);
  const answerKey = (await retrieved.json()) as {
    questions: Array<{ acceptedAnswers: string[]; isDropped: boolean }>;
  };
  assert.deepEqual(answerKey.questions[0].acceptedAnswers, ["A", "B"]);
  assert.equal(answerKey.questions[1].isDropped, true);

  await db
    .delete(answerKeys)
    .where(and(eq(answerKeys.examId, examId), eq(answerKeys.shiftId, shiftId)));
});

test("rejects answer keys without exactly 150 valid questions", () => {
  assert.throws(
    () => validateAnswerKeyQuestions(makeQuestions().slice(0, 149)),
    /exactly 150/,
  );
});

test("supports resumable batch upload, deduplication, invalid file rejection, and sheet image retrieval", async () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const traceId = randomUUID();
  const c1 = { candidateId: randomUUID(), allocationId: randomUUID(), examId, shiftId, traceId };
  const c2 = { candidateId: randomUUID(), allocationId: randomUUID(), examId, shiftId, traceId };

  await seedAnswerKey({ examId, shiftId });
  environment.addAllocation({ id: c1.allocationId, candidateId: c1.candidateId, shiftId });
  environment.addAllocation({ id: c2.allocationId, candidateId: c2.candidateId, shiftId });

  // Invalid file type rejected
  const badForm = new FormData();
  badForm.set("candidateId", c1.candidateId);
  badForm.set("allocationId", c1.allocationId);
  badForm.set("answers", JSON.stringify(makeAnswers()));
  badForm.set("image", new Blob([Buffer.from("bad")], { type: "text/plain" }), "bad.txt");
  const badRes = await fetch(`${environment.apiUrl}/api/scans/sheets`, {
    method: "POST",
    body: badForm,
  });
  assert.equal(badRes.status, 400);

  // Initiate batch of 2 sheets
  const batchRef = `HUB-BATCH-${randomUUID()}`;
  const initRes = await fetch(`${environment.apiUrl}/api/scans/batches`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      batchExternalRef: batchRef,
      examId,
      shiftId,
      expectedSheetCount: 2,
    }),
  });
  assert.equal(initRes.status, 201);
  const batch = (await initRes.json()) as { batchId: string; uploadedScanIndices: number[] };

  const img1 = Buffer.from("batch-sheet-image-1");
  const f1 = makeUploadForm({ candidateId: c1.candidateId, allocationId: c1.allocationId, answers: makeAnswers() });
  f1.set("scanIndex", "1");
  f1.set("image", new Blob([img1], { type: "image/png" }), "s1.png");
  const u1 = await fetch(`${environment.apiUrl}/api/scans/batches/${batch.batchId}/sheets`, {
    method: "POST",
    body: f1,
  });
  assert.equal(u1.status, 201);
  const s1 = (await u1.json()) as { sheetId: string };
  fixtures.push({ ...c1, sheetId: s1.sheetId });

  // Incomplete batch completion is rejected with 409
  const incompleteComplete = await fetch(`${environment.apiUrl}/api/scans/batches/${batch.batchId}/complete`, {
    method: "POST",
  });
  assert.equal(incompleteComplete.status, 409);

  // Resume batch by external ref
  const resumeRes = await fetch(`${environment.apiUrl}/api/scans/batches`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      batchExternalRef: batchRef,
      examId,
      shiftId,
      expectedSheetCount: 2,
    }),
  });
  assert.equal(resumeRes.status, 200);
  const resumed = (await resumeRes.json()) as { resumed: boolean; uploadedScanIndices: number[] };
  assert.equal(resumed.resumed, true);
  assert.deepEqual(resumed.uploadedScanIndices, [1]);

  // Upload sheet 2 + duplicate sheet 2
  const f2 = makeUploadForm({ candidateId: c2.candidateId, allocationId: c2.allocationId, answers: makeAnswers() });
  f2.set("scanIndex", "2");
  const u2 = await fetch(`${environment.apiUrl}/api/scans/batches/${batch.batchId}/sheets`, {
    method: "POST",
    body: f2,
  });
  assert.equal(u2.status, 201);
  const s2 = (await u2.json()) as { sheetId: string };
  fixtures.push({ ...c2, sheetId: s2.sheetId });

  const dupF2 = makeUploadForm({ candidateId: c2.candidateId, allocationId: c2.allocationId, answers: makeAnswers() });
  dupF2.set("scanIndex", "2");
  const dupU2 = await fetch(`${environment.apiUrl}/api/scans/batches/${batch.batchId}/sheets`, {
    method: "POST",
    body: dupF2,
  });
  assert.equal(dupU2.status, 200);

  // Complete batch -> queues 2 scoring outbox events
  const completeRes = await fetch(`${environment.apiUrl}/api/scans/batches/${batch.batchId}/complete`, {
    method: "POST",
  });
  assert.equal(completeRes.status, 200);
  const completeBody = (await completeRes.json()) as { queuedCount: number; status: string };
  assert.equal(completeBody.status, "completed");
  assert.equal(completeBody.queuedCount, 2);

  // Sheet image download with SHA-256 verification
  const imgRes = await fetch(`${environment.apiUrl}/api/scans/sheets/${s1.sheetId}/image`);
  assert.equal(imgRes.status, 200);
  const downloaded = Buffer.from(await imgRes.arrayBuffer());
  assert.equal(
    createHash("sha256").update(downloaded).digest("hex"),
    createHash("sha256").update(img1).digest("hex"),
  );

  // Clean batch after sheets are cleaned by after(), or detach batch_id first in cleanup
  await db
    .update(scannedSheets)
    .set({ batchId: null, scanIndex: null })
    .where(eq(scannedSheets.batchId, batch.batchId));
  await db.delete(sheetBatches).where(eq(sheetBatches.id, batch.batchId));
});

function signScanTestJwt(claims: Record<string, unknown>): string {
  const secret = process.env.AUTH_JWT_SECRET ?? "parikshahub-local-dev-secret-change-in-prod";
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

test("handles concurrent duplicate uploads safely, rejects conflicting sheet overwrites, and enforces RBAC (Invariants 4 & 10)", async () => {
  const fixture = {
    candidateId: randomUUID(),
    allocationId: randomUUID(),
    examId: randomUUID(),
    shiftId: randomUUID(),
    traceId: randomUUID(),
  };
  await seedAnswerKey(fixture);
  environment.addAllocation({
    id: fixture.allocationId,
    candidateId: fixture.candidateId,
    shiftId: fixture.shiftId,
  });

  const answers = makeAnswers();
  answers["1"] = "A";
  const [res1, res2] = await Promise.all([
    postSheet(fixture.candidateId, fixture.allocationId, answers),
    postSheet(fixture.candidateId, fixture.allocationId, answers),
  ]);
  assert.ok(
    (res1.status === 201 && res2.status === 200) ||
      (res1.status === 200 && res2.status === 201),
  );
  const body1 = (await res1.json()) as { sheetId: string };
  const body2 = (await res2.json()) as { sheetId: string };
  assert.equal(body1.sheetId, body2.sheetId);
  fixtures.push({ ...fixture, sheetId: body1.sheetId });

  const outboxRows = await db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateId, body1.sheetId),
        eq(outboxEvents.eventType, "sheet.score-requested"),
      ),
    );
  assert.equal(outboxRows.length, 1);

  // Conflicting answers for same allocation -> 409
  const conflictingAnswers = makeAnswers();
  conflictingAnswers["1"] = "D";
  const conflictRes = await postSheet(
    fixture.candidateId,
    fixture.allocationId,
    conflictingAnswers,
  );
  assert.equal(conflictRes.status, 409);

  // RBAC & candidate isolation when AUTH_REQUIRED=true
  const ownerToken = signScanTestJwt({
    sub: fixture.candidateId,
    role: "candidate",
    candidateId: fixture.candidateId,
  });
  const otherCandidateId = randomUUID();
  const otherToken = signScanTestJwt({
    sub: otherCandidateId,
    role: "candidate",
    candidateId: otherCandidateId,
  });
  const operatorToken = signScanTestJwt({
    sub: "staff:operator",
    role: "operator",
    username: "operator",
  });

  const prevAuth = process.env.AUTH_REQUIRED;
  process.env.AUTH_REQUIRED = "true";
  try {
    assert.equal(
      (await fetch(`${environment.apiUrl}/api/scans/sheets/${body1.sheetId}/image`)).status,
      401,
    );
    assert.equal(
      (
        await fetch(`${environment.apiUrl}/api/scans/sheets/${body1.sheetId}/image`, {
          headers: { authorization: `Bearer ${otherToken}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${environment.apiUrl}/api/scans/sheets/${body1.sheetId}/status`, {
          headers: { authorization: `Bearer ${otherToken}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${environment.apiUrl}/api/scans/results/${fixture.candidateId}`, {
          headers: { authorization: `Bearer ${otherToken}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${environment.apiUrl}/api/scans/sheets`, {
          method: "POST",
          headers: { authorization: `Bearer ${ownerToken}` },
          body: makeUploadForm({
            candidateId: fixture.candidateId,
            allocationId: fixture.allocationId,
            answers,
          }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${environment.apiUrl}/api/scans/sheets/${body1.sheetId}/image`, {
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${environment.apiUrl}/api/scans/sheets`, {
          headers: { authorization: `Bearer ${operatorToken}` },
        })
      ).status,
      200,
    );
  } finally {
    if (prevAuth === undefined) {
      delete process.env.AUTH_REQUIRED;
    } else {
      process.env.AUTH_REQUIRED = prevAuth;
    }
  }
});
