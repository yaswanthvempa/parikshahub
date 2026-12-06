import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { after, afterEach, before, test } from "node:test";
import { app } from "../src/app";
import { pool } from "../src/db";
import { processAdmitCardGenerateEvent } from "../src/services/admit-card.service";
import { handleAdmitCardDelivery } from "../src/worker/admit-card.worker";
import {
  ADMIT_CARD_BULK_DLQ,
  ADMIT_CARD_BULK_QUEUE,
} from "../src/messaging/rabbit";

type Fixture = {
  examId: string;
  examName: string;
  shiftId: string;
  districtIds: string[];
  centreId: string;
  candidateId: string;
  allocationRunIds: string[];
  allocationIds: string[];
};

let server: Server | undefined;
let baseUrl = "";
let fixture: Fixture | undefined;

async function createFixture(withAllocation = true): Promise<Fixture> {
  const suffix = randomUUID();
  const examName = `Admit card test ${suffix}`;
  const created: Fixture = {
    examId: randomUUID(),
    examName,
    shiftId: randomUUID(),
    districtIds: [randomUUID(), randomUUID(), randomUUID()],
    centreId: randomUUID(),
    candidateId: randomUUID(),
    allocationRunIds: [],
    allocationIds: [],
  };
  fixture = created;

  await pool.query(
    "INSERT INTO exams (id, name, exam_date, status) VALUES ($1, $2, $3, $4)",
    [created.examId, created.examName, "2026-12-31", "active"],
  );
  await pool.query(
    `INSERT INTO shifts (id, exam_id, shift_number, start_time, end_time)
     VALUES ($1, $2, 1, '09:00', '12:00')`,
    [created.shiftId, created.examId],
  );

  for (let index = 0; index < created.districtIds.length; index += 1) {
    await pool.query("INSERT INTO districts (id, name) VALUES ($1, $2)", [
      created.districtIds[index],
      `Admit card test ${suffix} district ${index + 1}`,
    ]);
  }
  await pool.query(
    `INSERT INTO centres (id, district_id, code, name, address)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      created.centreId,
      created.districtIds[0],
      `AC-${suffix}`,
      "Admit card test centre",
      "12 Test Road",
    ],
  );

  await pool.query(
    `INSERT INTO candidate_projections
       (candidate_id, application_id, full_name, date_of_birth, status,
        accessibility_needs, preferences, application_time)
     VALUES ($1, $2, 'Private Test Candidate', '2000-01-01', 'eligible',
             'none', $3::json, now())`,
    [
      created.candidateId,
      randomUUID(),
      JSON.stringify(
        created.districtIds.map((districtId, index) => ({
          districtId,
          rank: index + 1,
        })),
      ),
    ],
  );

  if (withAllocation) {
    await addAllocation(created);
  }
  return created;
}

async function addAllocation(testFixture: Fixture): Promise<string> {
  const allocationRunId = randomUUID();
  const allocationId = randomUUID();
  testFixture.allocationRunIds.push(allocationRunId);
  testFixture.allocationIds.push(allocationId);

  await pool.query(
    `INSERT INTO allocation_runs
       (id, exam_id, status, total_candidates, allocated_candidates,
        unallocated_candidates, completed_at)
     VALUES ($1, $2, 'completed', 1, 1, 0, now())`,
    [allocationRunId, testFixture.examId],
  );
  await pool.query(
    `INSERT INTO seat_allocations
       (id, allocation_run_id, candidate_id, centre_id, shift_id, is_current)
     VALUES ($1, $2, $3, $4, $5, true)`,
    [
      allocationId,
      allocationRunId,
      testFixture.candidateId,
      testFixture.centreId,
      testFixture.shiftId,
    ],
  );
  return allocationId;
}

async function cleanFixture(testFixture: Fixture): Promise<void> {
  await pool.query(
    `DELETE FROM outbox_events
     WHERE aggregate_id IN (SELECT id FROM admit_cards WHERE candidate_id = $1)`,
    [testFixture.candidateId],
  );
  await pool.query("DELETE FROM admit_cards WHERE candidate_id = $1", [
    testFixture.candidateId,
  ]);
  await pool.query(
    "DELETE FROM seat_allocations WHERE id = ANY($1::uuid[])",
    [testFixture.allocationIds],
  );
  await pool.query(
    "DELETE FROM allocation_runs WHERE id = ANY($1::uuid[])",
    [testFixture.allocationRunIds],
  );
  await pool.query(
    "DELETE FROM candidate_projections WHERE candidate_id = $1",
    [testFixture.candidateId],
  );
  await pool.query("DELETE FROM centres WHERE id = $1", [testFixture.centreId]);
  await pool.query("DELETE FROM shifts WHERE id = $1", [testFixture.shiftId]);
  await pool.query("DELETE FROM districts WHERE id = ANY($1::uuid[])", [
    testFixture.districtIds,
  ]);
  await pool.query("DELETE FROM exams WHERE id = $1", [testFixture.examId]);
}

async function getJson(response: Response) {
  return response.json();
}

before(async () => {
  const listeningServer = app.listen(0);
  server = listeningServer;
  await new Promise<void>((resolve, reject) => {
    listeningServer.once("error", reject);
    listeningServer.once("listening", resolve);
  });
  const address = listeningServer.address();
  if (!address || typeof address === "string") {
    throw new Error("The integration test server did not start on a TCP port.");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  if (fixture) {
    await cleanFixture(fixture);
    fixture = undefined;
  }
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await pool.end();
});

test("issues, retrieves and verifies a card for a current allocation", async () => {
  const testFixture = await createFixture();
  const issueResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  const card = await getJson(issueResponse);

  assert.equal(issueResponse.status, 201);
  assert.equal(card.allocationId, testFixture.allocationIds[0]);
  assert.equal(card.exam.name, testFixture.examName);
  assert.equal(card.centre.name, "Admit card test centre");
  assert.equal(card.shift.number, 1);
  assert.equal(typeof card.verificationToken, "string");
  assert.equal("candidateId" in card, false);
  assert.equal("fullName" in card, false);
  assert.equal("dateOfBirth" in card, false);

  const retrieveResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
  );
  const retrievedCard = await getJson(retrieveResponse);
  assert.equal(retrieveResponse.status, 200);
  assert.equal(retrievedCard.admitCardId, card.admitCardId);

  const verifyResponse = await fetch(
    `${baseUrl}/api/admit-cards/verify/${card.verificationToken}`,
  );
  const verified = await getJson(verifyResponse);
  assert.equal(verifyResponse.status, 200);
  assert.equal(verified.verified, true);
  assert.equal(verified.admitCard.allocationId, testFixture.allocationIds[0]);
  assert.equal("verificationToken" in verified.admitCard, false);
});

test("rejects a token that does not identify an admit card", async () => {
  const response = await fetch(
    `${baseUrl}/api/admit-cards/verify/${"A".repeat(43)}`,
  );
  const body = await getJson(response);

  assert.equal(response.status, 404);
  assert.equal(body.verified, false);
});

test("does not issue a card without a current allocation", async () => {
  const testFixture = await createFixture(false);
  const response = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );

  assert.equal(response.status, 404);
  const count = await pool.query(
    "SELECT count(*)::int AS count FROM admit_cards WHERE candidate_id = $1",
    [testFixture.candidateId],
  );
  assert.equal(count.rows[0].count, 0);
});

test("replaces a card when its allocation is replaced and keeps history", async () => {
  const testFixture = await createFixture();
  const firstResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  const firstCard = await getJson(firstResponse);

  await pool.query(
    `UPDATE seat_allocations
     SET is_current = false, replaced_at = now()
     WHERE id = $1`,
    [testFixture.allocationIds[0]],
  );
  const replacementAllocationId = await addAllocation(testFixture);
  const replacementResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  const replacementCard = await getJson(replacementResponse);

  assert.equal(replacementResponse.status, 201);
  assert.notEqual(replacementCard.admitCardId, firstCard.admitCardId);
  assert.equal(replacementCard.allocationId, replacementAllocationId);

  const oldVerification = await fetch(
    `${baseUrl}/api/admit-cards/verify/${firstCard.verificationToken}`,
  );
  assert.equal(oldVerification.status, 404);

  const history = await pool.query(
    `SELECT is_current, replaced_at
     FROM admit_cards
     WHERE candidate_id = $1
     ORDER BY issued_at`,
    [testFixture.candidateId],
  );
  assert.equal(history.rows.length, 2);
  assert.equal(history.rows[0].is_current, false);
  assert.notEqual(history.rows[0].replaced_at, null);
  assert.equal(history.rows[1].is_current, true);
});

test("verification and retrieval fail after an allocation is withdrawn", async () => {
  const testFixture = await createFixture();
  const issueResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  const card = await getJson(issueResponse);
  await pool.query(
    `UPDATE seat_allocations
     SET is_current = false, replaced_at = now()
     WHERE id = $1`,
    [testFixture.allocationIds[0]],
  );

  const verifyResponse = await fetch(
    `${baseUrl}/api/admit-cards/verify/${card.verificationToken}`,
  );
  const retrieveResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
  );
  assert.equal(verifyResponse.status, 404);
  assert.equal(retrieveResponse.status, 404);

  const history = await pool.query(
    "SELECT count(*)::int AS count FROM admit_cards WHERE candidate_id = $1",
    [testFixture.candidateId],
  );
  assert.equal(history.rows[0].count, 1);
});

test("issuing twice for the same allocation does not create duplicate cards", async () => {
  const testFixture = await createFixture();
  const firstResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  const firstCard = await getJson(firstResponse);
  const secondResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  const secondCard = await getJson(secondResponse);

  assert.equal(firstResponse.status, 201);
  assert.equal(secondResponse.status, 200);
  assert.equal(firstCard.admitCardId, secondCard.admitCardId);

  const count = await pool.query(
    `SELECT count(*)::int AS count FROM admit_cards
     WHERE candidate_id = $1 AND is_current = true`,
    [testFixture.candidateId],
  );
  assert.equal(count.rows[0].count, 1);
});

test("AdmitCardWorker generates verifiable PDF in MinIO, handles duplicate/killed delivery, and supports withdrawal", async () => {
  const testFixture = await createFixture();
  const issueResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
    { method: "POST" },
  );
  assert.equal(issueResponse.status, 201);
  const card = (await issueResponse.json()) as {
    admitCardId: string;
    verificationToken: string;
  };

  const outboxRow = await pool.query(
    `SELECT event FROM outbox_events WHERE aggregate_id = $1`,
    [card.admitCardId],
  );
  assert.equal(outboxRow.rows.length, 1);
  const generateEvent = outboxRow.rows[0].event as Record<string, unknown>;

  // Simulate worker crash BEFORE ack after partial processing vs duplicate redelivery
  const processed = await processAdmitCardGenerateEvent(generateEvent);
  assert.equal(processed.duplicate, false);
  assert.ok(processed.objectKey);

  // Redelivery after restart must be idempotent
  const redelivered = await processAdmitCardGenerateEvent(generateEvent);
  assert.equal(redelivered.duplicate, true);

  // Download PDF and verify magic bytes and SHA-256
  const pdfResponse = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}/pdf`,
  );
  assert.equal(pdfResponse.status, 200);
  const pdfBytes = Buffer.from(await pdfResponse.arrayBuffer());
  assert.equal(pdfBytes.subarray(0, 5).toString("utf8"), "%PDF-");
  const expectedSha = pdfResponse.headers.get("x-pdf-sha256");
  assert.equal(
    createHash("sha256").update(pdfBytes).digest("hex"),
    expectedSha,
  );

  // Withdraw admit card -> QR fails & outbox has admit-card.invalidated
  const withdrawRes = await fetch(
    `${baseUrl}/api/admit-cards/${testFixture.candidateId}/withdraw`,
    { method: "POST" },
  );
  assert.equal(withdrawRes.status, 200);

  const verifyAfterWithdraw = await fetch(
    `${baseUrl}/api/admit-cards/verify/${card.verificationToken}`,
  );
  assert.equal(verifyAfterWithdraw.status, 404);

  const invalidatedOutbox = await pool.query(
    `SELECT event_type FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'admit-card.invalidated'`,
    [card.admitCardId],
  );
  assert.equal(invalidatedOutbox.rows.length, 1);
});

test("AdmitCardWorker routes transient failures to retry and permanent failures to DLQ", async () => {
  const published: Array<{ queue: string; headers: Record<string, unknown> }> = [];
  let acked = false;
  const channel = {
    ack: () => {
      acked = true;
    },
    publish: async (
      queue: string,
      _content: Buffer,
      headers: Record<string, unknown>,
    ) => {
      published.push({ queue, headers });
    },
  };

  // Malformed JSON -> DLQ immediately
  await handleAdmitCardDelivery(
    ADMIT_CARD_BULK_QUEUE,
    ADMIT_CARD_BULK_DLQ,
    channel,
    { content: Buffer.from("not-json"), properties: { headers: {} } } as never,
    {
      process: async () => undefined,
      markFailed: async () => undefined,
    },
  );
  assert.equal(acked, true);
  assert.equal(published[0]?.queue, ADMIT_CARD_BULK_DLQ);

  // Transient error -> retry queue
  acked = false;
  published.length = 0;
  const validEvent = {
    eventId: randomUUID(),
    eventType: "admit-card.generate-requested",
    schemaVersion: 1,
    traceId: randomUUID(),
    aggregateId: randomUUID(),
    occurredAt: new Date().toISOString(),
    payload: {
      admitCardId: randomUUID(),
      candidateId: randomUUID(),
      allocationId: randomUUID(),
      runId: null,
      version: 1,
      priority: false,
    },
  };
  await handleAdmitCardDelivery(
    ADMIT_CARD_BULK_QUEUE,
    ADMIT_CARD_BULK_DLQ,
    channel,
    {
      content: Buffer.from(JSON.stringify(validEvent)),
      properties: { headers: {} },
    } as never,
    {
      process: async () => {
        throw new Error("Temporary S3 timeout");
      },
      markFailed: async () => undefined,
    },
  );
  assert.equal(acked, true);
  assert.equal(published[0]?.queue, `${ADMIT_CARD_BULK_QUEUE}.retry.1000ms`);
  assert.equal(published[0]?.headers["x-admit-card-attempt"], 1);
});

function signAdmitTestJwt(claims: Record<string, unknown>): string {
  const secret = process.env.AUTH_JWT_SECRET ?? "parikshahub-local-dev-secret-change-in-prod";
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

test("Scenario 4 bulk run resumes without missing or duplicate cards, priority reissue works, withdrawal blocks PDF, and RBAC isolates candidates (Invariants 8 & 10)", async () => {
  const testFixture = await createFixture();
  const c2 = randomUUID();
  const allocRunId = testFixture.allocationRunIds[0];
  const alloc2Id = randomUUID();

  await pool.query(
    `INSERT INTO candidate_projections
       (candidate_id, application_id, full_name, date_of_birth, status,
        accessibility_needs, preferences, application_time)
     VALUES ($1, $2, 'Second Bulk Candidate', '2000-02-02', 'eligible',
             'none', $3::json, now())`,
    [
      c2,
      randomUUID(),
      JSON.stringify(
        testFixture.districtIds.map((districtId, index) => ({
          districtId,
          rank: index + 1,
        })),
      ),
    ],
  );
  await pool.query(
    `INSERT INTO seat_allocations
       (id, allocation_run_id, candidate_id, centre_id, shift_id, is_current)
     VALUES ($1, $2, $3, $4, $5, true)`,
    [alloc2Id, allocRunId, c2, testFixture.centreId, testFixture.shiftId],
  );

  let runId: string | undefined;
  try {
    // Trigger bulk admit card run
    const runRes = await fetch(`${baseUrl}/api/admit-cards/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ examId: testFixture.examId, priority: false }),
    });
    assert.equal(runRes.status, 202);
    const runBody = (await runRes.json()) as { id: string; status: string };
    runId = runBody.id;

    const cards = await pool.query(
      `SELECT id, candidate_id FROM admit_cards WHERE candidate_id = ANY($1::uuid[])`,
      [[testFixture.candidateId, c2]],
    );
    assert.equal(cards.rows.length, 2);

    const outboxRows = await pool.query(
      `SELECT event FROM outbox_events WHERE aggregate_id = ANY($1::uuid[]) AND event_type = 'admit-card.generate-requested'`,
      [cards.rows.map((r: { id: string }) => r.id)],
    );
    assert.equal(outboxRows.rows.length, 2);

    // Process only the first card (simulating worker crash halfway through run)
    const firstProcessed = await processAdmitCardGenerateEvent(outboxRows.rows[0].event);
    assert.equal(firstProcessed.duplicate, false);

    // After restart, re-deliver BOTH events (first is duplicate, second completes the run)
    const redeliverFirst = await processAdmitCardGenerateEvent(outboxRows.rows[0].event);
    assert.equal(redeliverFirst.duplicate, true);
    const secondProcessed = await processAdmitCardGenerateEvent(outboxRows.rows[1].event);
    assert.equal(secondProcessed.duplicate, false);

    const runRow = await pool.query(
      `SELECT status, generated_cards, total_cards FROM admit_card_runs WHERE id = $1`,
      [runBody.id],
    );
    assert.equal(runRow.rows[0].status, "completed");
    assert.equal(runRow.rows[0].generated_cards >= 2, true);

    // Priority forceReissue increments version and invalidates old verification token
    const beforeReissue = await (
      await fetch(`${baseUrl}/api/admit-cards/${testFixture.candidateId}`)
    ).json() as { verificationToken: string; version: number };

    const reissueRes = await fetch(
      `${baseUrl}/api/admit-cards/${testFixture.candidateId}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ priority: true, forceReissue: true }),
      },
    );
    assert.equal(reissueRes.status, 201);
    const reissued = (await reissueRes.json()) as {
      admitCardId: string;
      version: number;
      verificationToken: string;
    };
    assert.equal(reissued.version, beforeReissue.version + 1);
    assert.equal(
      (await fetch(`${baseUrl}/api/admit-cards/verify/${beforeReissue.verificationToken}`)).status,
      404,
    );

    // Process reissued card PDF so it's ready, then test RBAC + withdrawal PDF failure
    const reissueOutbox = await pool.query(
      `SELECT event FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'admit-card.generate-requested'`,
      [reissued.admitCardId],
    );
    assert.equal((reissueOutbox.rows[0].event as { payload: { priority: boolean } }).payload.priority, true);
    await processAdmitCardGenerateEvent(reissueOutbox.rows[0].event);

    const token1 = signAdmitTestJwt({
      sub: testFixture.candidateId,
      role: "candidate",
      candidateId: testFixture.candidateId,
    });
    const token2 = signAdmitTestJwt({ sub: c2, role: "candidate", candidateId: c2 });
    const staffToken = signAdmitTestJwt({ sub: "staff:admin", role: "admin", username: "admin" });

    const prevAuth = process.env.AUTH_REQUIRED;
    process.env.AUTH_REQUIRED = "true";
    try {
      assert.equal(
        (await fetch(`${baseUrl}/api/admit-cards/${testFixture.candidateId}`)).status,
        401,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admit-cards/${testFixture.candidateId}`, {
            headers: { authorization: `Bearer ${token2}` },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admit-cards/${testFixture.candidateId}/pdf`, {
            headers: { authorization: `Bearer ${token2}` },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admit-cards/runs`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token1}`,
            },
            body: JSON.stringify({ examId: testFixture.examId }),
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admit-cards/${testFixture.candidateId}/pdf`, {
            headers: { authorization: `Bearer ${token1}` },
          })
        ).status,
        200,
      );

      // Withdraw allocation -> invalidates admit card QR, GET, and PDF download everywhere (Invariant 8)
      const withdrawAlloc = await fetch(
        `${baseUrl}/api/allocations/${testFixture.candidateId}/withdraw`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${staffToken}`,
          },
          body: JSON.stringify({ reason: "Disqualified" }),
        },
      );
      assert.equal(withdrawAlloc.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/admit-cards/verify/${reissued.verificationToken}`)).status,
        404,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/admit-cards/${testFixture.candidateId}/pdf`, {
            headers: { authorization: `Bearer ${token1}` },
          })
        ).status,
        404,
      );
    } finally {
      if (prevAuth === undefined) {
        delete process.env.AUTH_REQUIRED;
      } else {
        process.env.AUTH_REQUIRED = prevAuth;
      }
    }
  } finally {
    await pool.query(
      `DELETE FROM outbox_events WHERE aggregate_id IN (SELECT id FROM admit_cards WHERE candidate_id = ANY($1::uuid[]))`,
      [[testFixture.candidateId, c2]],
    );
    await pool.query("DELETE FROM admit_cards WHERE candidate_id = ANY($1::uuid[])", [
      [testFixture.candidateId, c2],
    ]);
    if (runId) {
      await pool.query("DELETE FROM admit_card_runs WHERE id = $1", [runId]);
    }
    await pool.query("DELETE FROM seat_allocations WHERE id = $1", [alloc2Id]);
    await pool.query("DELETE FROM candidate_projections WHERE candidate_id = $1", [c2]);
  }
});
