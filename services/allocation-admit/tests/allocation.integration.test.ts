import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { after, afterEach, before, test } from "node:test";
import { app } from "../src/app";
import { pool } from "../src/db";
import {
  processApplicationSubmittedEvent,
  processFeePaymentConfirmedEvent,
} from "../src/services/projection.service";

type Fixture = {
  examId: string;
  shiftId: string;
  districtIds: string[];
  centreIds: string[];
  candidateIds: string[];
  runIds: string[];
  suffix: string;
};

let server: Server | undefined;
let baseUrl = "";
let fixture: Fixture | undefined;

async function createFixture(
  capacities: [number, number, number] = [1, 1, 1],
  candidateCount = 1,
): Promise<Fixture> {
  const suffix = randomUUID();
  const created: Fixture = {
    examId: randomUUID(),
    shiftId: randomUUID(),
    districtIds: [randomUUID(), randomUUID(), randomUUID()],
    centreIds: [randomUUID(), randomUUID(), randomUUID()],
    candidateIds: Array.from({ length: candidateCount }, () => randomUUID()),
    runIds: [],
    suffix,
  };
  fixture = created;

  await pool.query(
    "INSERT INTO exams (id, name, exam_date, status) VALUES ($1, $2, $3, $4)",
    [created.examId, `Allocation test ${suffix}`, "2026-12-31", "active"],
  );
  await pool.query(
    `INSERT INTO shifts (id, exam_id, shift_number, start_time, end_time)
     VALUES ($1, $2, 1, '09:00', '12:00')`,
    [created.shiftId, created.examId],
  );

  for (let index = 0; index < created.districtIds.length; index += 1) {
    const districtId = created.districtIds[index];
    const centreId = created.centreIds[index];
    await pool.query("INSERT INTO districts (id, name) VALUES ($1, $2)", [
      districtId,
      `Allocation test ${suffix} district ${index + 1}`,
    ]);
    await pool.query(
      `INSERT INTO centres (id, district_id, code, name, address)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        centreId,
        districtId,
        `C-${suffix}-${index + 1}`,
        `Allocation test centre ${index + 1}`,
        "Test address",
      ],
    );
    await pool.query(
      `INSERT INTO centre_capacity (id, centre_id, shift_id, seat_count)
       VALUES ($1, $2, $3, $4)`,
      [randomUUID(), centreId, created.shiftId, capacities[index]],
    );
  }

  const preferences = created.districtIds.map((districtId, index) => ({
    districtId,
    rank: index + 1,
  }));
  for (let index = 0; index < created.candidateIds.length; index += 1) {
    await pool.query(
      `INSERT INTO candidate_projections
         (candidate_id, application_id, full_name, date_of_birth, status,
          accessibility_needs, preferences, application_time)
       VALUES ($1, $2, $3, $4, 'eligible', 'none', $5::json, $6::timestamptz)`,
      [
        created.candidateIds[index],
        randomUUID(),
        `Allocation test candidate ${index + 1}`,
        "2000-01-01",
        JSON.stringify(preferences),
        new Date(Date.now() + index).toISOString(),
      ],
    );
  }

  return created;
}

async function addEarlierCentre(testFixture: Fixture): Promise<string> {
  const centreId = randomUUID();
  testFixture.centreIds.push(centreId);
  await pool.query(
    `INSERT INTO centres (id, district_id, code, name, address)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      centreId,
      testFixture.districtIds[0],
      `A-${testFixture.suffix}`,
      "Earlier-sorting test centre",
      "Test address",
    ],
  );
  await pool.query(
    `INSERT INTO centre_capacity (id, centre_id, shift_id, seat_count)
     VALUES ($1, $2, $3, 1)`,
    [randomUUID(), centreId, testFixture.shiftId],
  );
  return centreId;
}

async function startRun(testFixture: Fixture, runId = randomUUID()) {
  testFixture.runIds.push(runId);
  const response = await fetch(`${baseUrl}/api/allocations/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      examId: testFixture.examId,
      runId,
      candidateIds: testFixture.candidateIds,
    }),
  });
  return { response, body: await response.json() };
}

async function cleanFixture(testFixture: Fixture): Promise<void> {
  await pool.query(
    `DELETE FROM seat_allocations
     WHERE candidate_id = ANY($1::uuid[]) OR allocation_run_id = ANY($2::uuid[])`,
    [testFixture.candidateIds, testFixture.runIds],
  );
  await pool.query("DELETE FROM allocation_runs WHERE id = ANY($1::uuid[])", [
    testFixture.runIds,
  ]);
  await pool.query(
    `DELETE FROM centre_capacity
     WHERE centre_id = ANY($1::uuid[]) OR shift_id = $2`,
    [testFixture.centreIds, testFixture.shiftId],
  );
  await pool.query(
    "DELETE FROM candidate_projections WHERE candidate_id = ANY($1::uuid[])",
    [testFixture.candidateIds],
  );
  await pool.query("DELETE FROM centres WHERE id = ANY($1::uuid[])", [
    testFixture.centreIds,
  ]);
  await pool.query("DELETE FROM shifts WHERE id = $1", [testFixture.shiftId]);
  await pool.query("DELETE FROM districts WHERE id = ANY($1::uuid[])", [
    testFixture.districtIds,
  ]);
  await pool.query("DELETE FROM exams WHERE id = $1", [testFixture.examId]);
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

test("chooses the first preference and the deterministic centre", async () => {
  const testFixture = await createFixture();
  const earlierCentreId = await addEarlierCentre(testFixture);
  const { response, body } = await startRun(testFixture);

  assert.equal(response.status, 200);
  assert.equal(body.allocatedCandidates, 1);
  const allocationResponse = await fetch(
    `${baseUrl}/api/allocations/${testFixture.candidateIds[0]}`,
  );
  const allocationBody = await allocationResponse.json();
  assert.equal(allocationResponse.status, 200);
  assert.equal(allocationBody.allocation.centreId, earlierCentreId);
  assert.equal(
    allocationBody.allocation.districtId,
    testFixture.districtIds[0],
  );
});

test("falls back to the second preference when the first is full", async () => {
  const testFixture = await createFixture([0, 1, 1]);
  const { response } = await startRun(testFixture);
  const allocationResponse = await fetch(
    `${baseUrl}/api/allocations/${testFixture.candidateIds[0]}`,
  );
  const allocationBody = await allocationResponse.json();

  assert.equal(response.status, 200);
  assert.equal(allocationBody.allocation.districtId, testFixture.districtIds[1]);
});

test("falls back to the third preference when the first two are full", async () => {
  const testFixture = await createFixture([0, 0, 1]);
  const { response } = await startRun(testFixture);
  const allocationResponse = await fetch(
    `${baseUrl}/api/allocations/${testFixture.candidateIds[0]}`,
  );
  const allocationBody = await allocationResponse.json();

  assert.equal(response.status, 200);
  assert.equal(allocationBody.allocation.districtId, testFixture.districtIds[2]);
});

test("reports a candidate as unallocated when all preferred districts are full", async () => {
  const testFixture = await createFixture([0, 0, 0]);
  const { response, body } = await startRun(testFixture);

  assert.equal(response.status, 200);
  assert.equal(body.totalCandidates, 1);
  assert.equal(body.allocatedCandidates, 0);
  assert.equal(body.unallocatedCandidates, 1);
  const allocationResponse = await fetch(
    `${baseUrl}/api/allocations/${testFixture.candidateIds[0]}`,
  );
  assert.equal(allocationResponse.status, 404);
});

test("repeated requests with one runId return the saved summary without duplicates", async () => {
  const testFixture = await createFixture();
  const runId = randomUUID();
  const first = await startRun(testFixture, runId);
  const second = await startRun(testFixture, runId);

  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  assert.equal(second.body.allocatedCandidates, 1);
  const runResponse = await fetch(
    `${baseUrl}/api/allocations/run/${runId}`,
  );
  const runBody = await runResponse.json();
  assert.equal(runResponse.status, 200);
  assert.equal(runBody.runId, runId);

  const count = await pool.query(
    "SELECT count(*)::int AS count FROM seat_allocations WHERE candidate_id = $1 AND is_current = true",
    [testFixture.candidateIds[0]],
  );
  assert.equal(count.rows[0].count, 1);
});

test("concurrent runs do not overbook a centre/shift", async () => {
  const testFixture = await createFixture([1, 0, 0], 2);
  const [first, second] = await Promise.all([
    startRun(testFixture),
    startRun(testFixture),
  ]);

  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  assert.equal(first.body.allocatedCandidates, 1);
  assert.equal(second.body.allocatedCandidates, 1);

  const result = await pool.query(
    `SELECT capacity.allocated_count,
            count(allocation.id)::int AS current_allocations
     FROM centre_capacity AS capacity
     LEFT JOIN seat_allocations AS allocation
       ON allocation.centre_id = capacity.centre_id
      AND allocation.shift_id = capacity.shift_id
      AND allocation.is_current = true
     WHERE capacity.centre_id = $1
     GROUP BY capacity.allocated_count`,
    [testFixture.centreIds[0]],
  );
  assert.equal(result.rows[0].allocated_count, 1);
  assert.equal(result.rows[0].current_allocations, 1);
});

test("rejects malformed run input", async () => {
  const response = await fetch(`${baseUrl}/api/allocations/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ examId: "not-a-uuid" }),
  });

  assert.equal(response.status, 400);
});

test("enforces accessibility constraints, reallocation, history, and failed run recovery", async () => {
  const testFixture = await createFixture([2, 2, 2], 1);
  // Mark default centre[0] as NOT accessible, and add an accessible centre in district[0] with later code
  await pool.query(
    `UPDATE centres SET ground_floor_available = false, scribe_available = false WHERE id = $1`,
    [testFixture.centreIds[0]],
  );
  const accessibleCentreId = randomUUID();
  testFixture.centreIds.push(accessibleCentreId);
  await pool.query(
    `INSERT INTO centres (id, district_id, code, name, address, ground_floor_available, scribe_available)
     VALUES ($1, $2, $3, 'Accessible Centre', 'Accessible St', true, true)`,
    [accessibleCentreId, testFixture.districtIds[0], `Z-${testFixture.suffix}`],
  );
  await pool.query(
    `INSERT INTO centre_capacity (id, centre_id, shift_id, seat_count)
     VALUES ($1, $2, $3, 2)`,
    [randomUUID(), accessibleCentreId, testFixture.shiftId],
  );
  await pool.query(
    `UPDATE candidate_projections SET accessibility_needs = 'both' WHERE candidate_id = $1`,
    [testFixture.candidateIds[0]],
  );

  // Failed run recovery with same runId
  const failedRunId = randomUUID();
  testFixture.runIds.push(failedRunId);
  await pool.query(
    `INSERT INTO allocation_runs (id, exam_id, status, total_candidates, allocated_candidates, unallocated_candidates)
     VALUES ($1, $2, 'failed', 1, 0, 1)`,
    [failedRunId, testFixture.examId],
  );
  const recovered = await startRun(testFixture, failedRunId);
  assert.equal(recovered.response.status, 200);
  assert.equal(recovered.body.status, "completed");
  assert.equal(recovered.body.allocatedCandidates, 1);

  const allocRes = await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[0]}`);
  const allocBody = (await allocRes.json()) as { allocation: { centreId: string } };
  assert.equal(allocBody.allocation.centreId, accessibleCentreId);

  // Reallocate excluding current centre -> moves to district[1] or [2] (make district[1] accessible)
  await pool.query(
    `UPDATE centres SET ground_floor_available = true, scribe_available = true WHERE id = $1`,
    [testFixture.centreIds[1]],
  );
  const reallocRes = await fetch(
    `${baseUrl}/api/allocations/${testFixture.candidateIds[0]}/reallocate`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        excludeCentreId: accessibleCentreId,
        reason: "Centre maintenance",
      }),
    },
  );
  assert.equal(reallocRes.status, 200);
  const reallocBody = (await reallocRes.json()) as {
    reallocated: boolean;
    currentAllocation: { centreId: string; allocationRunId: string };
  };
  assert.equal(reallocBody.reallocated, true);
  assert.equal(reallocBody.currentAllocation.centreId, testFixture.centreIds[1]);
  testFixture.runIds.push(reallocBody.currentAllocation.allocationRunId);

  const historyRes = await fetch(
    `${baseUrl}/api/allocations/${testFixture.candidateIds[0]}/history`,
  );
  assert.equal(historyRes.status, 200);
  const history = (await historyRes.json()) as {
    history: Array<{ isCurrent: boolean; centreId: string }>;
  };
  assert.equal(history.history.length, 2);
  assert.equal(history.history.filter((h) => h.isCurrent).length, 1);
});

test("processes projection events idempotently and rejects unknown district references", async () => {
  const suffix = randomUUID();
  const examId = randomUUID();
  const districtIds = [randomUUID(), randomUUID(), randomUUID()];
  const candidateId = randomUUID();
  const applicationId = randomUUID();
  const eventIds: string[] = [];

  await pool.query(
    "INSERT INTO exams (id, name, exam_date, status) VALUES ($1, $2, '2026-12-31', 'active')",
    [examId, `Proj test ${suffix}`],
  );
  for (let i = 0; i < 3; i += 1) {
    await pool.query("INSERT INTO districts (id, name) VALUES ($1, $2)", [
      districtIds[i],
      `Proj district ${suffix}-${i}`,
    ]);
  }

  try {
    const submittedEventId = randomUUID();
    const paidEventId = randomUUID();
    eventIds.push(submittedEventId, paidEventId);

    const preferences = districtIds.map((districtId, i) => ({ districtId, rank: i + 1 }));
    const submittedEvent = {
      eventId: submittedEventId,
      eventType: "application.submitted" as const,
      schemaVersion: 1 as const,
      traceId: randomUUID(),
      aggregateId: applicationId,
      occurredAt: new Date().toISOString(),
      payload: {
        applicantId: 999001,
        candidateId,
        applicationId,
        applicationNumber: "PH2026-999001",
        fullName: "Projected Candidate",
        dateOfBirth: "1999-01-01",
        accessibilityNeeds: "scribe",
        districtPreferences: preferences,
        submittedAt: new Date().toISOString(),
      },
    };

    const firstSub = await processApplicationSubmittedEvent(submittedEvent);
    assert.equal(firstSub.duplicate, false);
    assert.equal(firstSub.status, "pending_payment");

    const dupSub = await processApplicationSubmittedEvent(submittedEvent);
    assert.equal(dupSub.duplicate, true);

    const paidEvent = {
      eventId: paidEventId,
      eventType: "fee.payment-confirmed" as const,
      schemaVersion: 1 as const,
      traceId: randomUUID(),
      aggregateId: applicationId,
      occurredAt: new Date().toISOString(),
      payload: {
        applicantId: 999001,
        candidateId,
        applicationId,
        fullName: "Projected Candidate",
        dateOfBirth: "1999-01-01",
        accessibilityNeeds: "scribe",
        districtPreferences: null,
        hasFullFeeWaiver: false,
        amountInRupees: 500,
        gatewayPaymentReference: `GW-${suffix}`,
        paidAt: new Date().toISOString(),
        submittedAt: new Date().toISOString(),
      },
    };

    const firstPaid = await processFeePaymentConfirmedEvent(paidEvent);
    assert.equal(firstPaid.duplicate, false);
    assert.equal(firstPaid.status, "eligible");

    // Reject unknown district reference
    const badEventId = randomUUID();
    eventIds.push(badEventId);
    await assert.rejects(
      processApplicationSubmittedEvent({
        ...submittedEvent,
        eventId: badEventId,
        payload: {
          ...submittedEvent.payload,
          districtPreferences: [
            { districtId: randomUUID(), rank: 1 },
            { districtId: randomUUID(), rank: 2 },
            { districtId: randomUUID(), rank: 3 },
          ],
        },
      }),
      /unknown district/i,
    );
  } finally {
    await pool.query("DELETE FROM inbox_events WHERE event_id = ANY($1::uuid[])", [eventIds]);
    await pool.query("DELETE FROM candidate_projections WHERE candidate_id = $1", [candidateId]);
    await pool.query("DELETE FROM districts WHERE id = ANY($1::uuid[])", [districtIds]);
    await pool.query("DELETE FROM exams WHERE id = $1", [examId]);
  }
});

test("scaled-down 9-lakh-concept allocation is deterministic with zero capacity overflow across 30 districts", async () => {
  const suffix = randomUUID();
  const examId = randomUUID();
  const shiftIds = [randomUUID(), randomUUID(), randomUUID()];
  const districtIds = Array.from({ length: 30 }, () => randomUUID());
  const centreIds = Array.from({ length: 30 }, () => randomUUID());
  const candidateIds = Array.from({ length: 120 }, () => randomUUID());
  const runIds: string[] = [];

  await pool.query(
    "INSERT INTO exams (id, name, exam_date, status) VALUES ($1, $2, '2026-12-20', 'active')",
    [examId, `Scale-down test ${suffix}`],
  );
  for (let s = 0; s < 3; s += 1) {
    await pool.query(
      "INSERT INTO shifts (id, exam_id, shift_number, start_time, end_time) VALUES ($1, $2, $3, '09:00', '11:30')",
      [shiftIds[s], examId, s + 1],
    );
  }
  for (let d = 0; d < 30; d += 1) {
    await pool.query("INSERT INTO districts (id, name) VALUES ($1, $2)", [
      districtIds[d],
      `Scale-${suffix}-D${d}`,
    ]);
    await pool.query(
      `INSERT INTO centres (id, district_id, code, name, address, ground_floor_available, scribe_available)
       VALUES ($1, $2, $3, $4, 'Address', true, true)`,
      [centreIds[d], districtIds[d], `S-${suffix.slice(0, 6)}-${String(d).padStart(2, "0")}`, `Centre ${d}`],
    );
    for (const shiftId of shiftIds) {
      await pool.query(
        "INSERT INTO centre_capacity (id, centre_id, shift_id, seat_count) VALUES ($1, $2, $3, 2)",
        [randomUUID(), centreIds[d], shiftId],
      );
    }
  }

  for (let i = 0; i < candidateIds.length; i += 1) {
    const prefs = [
      { districtId: districtIds[i % 30], rank: 1 },
      { districtId: districtIds[(i + 1) % 30], rank: 2 },
      { districtId: districtIds[(i + 2) % 30], rank: 3 },
    ];
    await pool.query(
      `INSERT INTO candidate_projections
         (candidate_id, application_id, full_name, date_of_birth, status, payment_confirmed,
          accessibility_needs, preferences, application_time)
       VALUES ($1, $2, $3, '2000-01-01', 'eligible', true, 'none', $4::json, $5::timestamptz)`,
      [
        candidateIds[i],
        randomUUID(),
        `Scale Candidate ${i}`,
        JSON.stringify(prefs),
        new Date(1700000000000 + i * 1000).toISOString(),
      ],
    );
  }

  try {
    const run1 = randomUUID();
    runIds.push(run1);
    const res1 = await fetch(`${baseUrl}/api/allocations/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ examId, runId: run1, candidateIds }),
    });
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as { allocatedCandidates: number };
    assert.equal(body1.allocatedCandidates, 120);

    const firstMapping = await pool.query(
      `SELECT candidate_id, centre_id, shift_id FROM seat_allocations
       WHERE candidate_id = ANY($1::uuid[]) ORDER BY candidate_id`,
      [candidateIds],
    );

    // Clear allocations & reset counts, rerun with identical input -> must produce identical mapping
    await pool.query("DELETE FROM seat_allocations WHERE candidate_id = ANY($1::uuid[])", [candidateIds]);
    await pool.query(
      "UPDATE centre_capacity SET allocated_count = 0 WHERE centre_id = ANY($1::uuid[])",
      [centreIds],
    );

    const run2 = randomUUID();
    runIds.push(run2);
    const res2 = await fetch(`${baseUrl}/api/allocations/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ examId, runId: run2, candidateIds }),
    });
    assert.equal(res2.status, 200);
    const secondMapping = await pool.query(
      `SELECT candidate_id, centre_id, shift_id FROM seat_allocations
       WHERE candidate_id = ANY($1::uuid[]) ORDER BY candidate_id`,
      [candidateIds],
    );

    assert.deepEqual(firstMapping.rows, secondMapping.rows);

    const overflow = await pool.query(
      `SELECT count(*)::int AS count FROM centre_capacity
       WHERE centre_id = ANY($1::uuid[]) AND allocated_count > seat_count`,
      [centreIds],
    );
    assert.equal(overflow.rows[0].count, 0);
  } finally {
    await pool.query("DELETE FROM seat_allocations WHERE candidate_id = ANY($1::uuid[])", [candidateIds]);
    await pool.query("DELETE FROM allocation_runs WHERE id = ANY($1::uuid[])", [runIds]);
    await pool.query("DELETE FROM centre_capacity WHERE centre_id = ANY($1::uuid[])", [centreIds]);
    await pool.query("DELETE FROM candidate_projections WHERE candidate_id = ANY($1::uuid[])", [candidateIds]);
    await pool.query("DELETE FROM centres WHERE id = ANY($1::uuid[])", [centreIds]);
    await pool.query("DELETE FROM shifts WHERE id = ANY($1::uuid[])", [shiftIds]);
    await pool.query("DELETE FROM districts WHERE id = ANY($1::uuid[])", [districtIds]);
    await pool.query("DELETE FROM exams WHERE id = $1", [examId]);
  }
});

function signTestJwt(claims: Record<string, unknown>): string {
  const secret = process.env.AUTH_JWT_SECRET ?? "parikshahub-local-dev-secret-change-in-prod";
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

test("prioritizes earlier applicationTime, avoids double allocation on a new runId, and enforces RBAC (Invariants 3 & 10)", async () => {
  const testFixture = await createFixture([1, 0, 0], 2);
  // Make candidate[1] apply earlier than candidate[0]
  await pool.query(
    "UPDATE candidate_projections SET application_time = $1 WHERE candidate_id = $2",
    ["2026-01-01T08:00:00.000Z", testFixture.candidateIds[1]],
  );
  await pool.query(
    "UPDATE candidate_projections SET application_time = $1 WHERE candidate_id = $2",
    ["2026-01-01T09:00:00.000Z", testFixture.candidateIds[0]],
  );

  const firstRun = await startRun(testFixture);
  assert.equal(firstRun.response.status, 200);
  assert.equal(firstRun.body.allocatedCandidates, 1);

  // Earlier candidate[1] holds the sole seat; candidate[0] is unallocated
  const alloc1 = await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[1]}`);
  assert.equal(alloc1.status, 200);
  const alloc0 = await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[0]}`);
  assert.equal(alloc0.status, 404);

  // Rerunning with a DIFFERENT runId does not double-allocate candidate[1] or exceed seat count
  const secondRun = await startRun(testFixture);
  assert.equal(secondRun.response.status, 200);
  const seatCountRes = await pool.query(
    "SELECT count(*)::int AS count FROM seat_allocations WHERE candidate_id = $1 AND is_current = true",
    [testFixture.candidateIds[1]],
  );
  assert.equal(seatCountRes.rows[0].count, 1);
  const capRes = await pool.query(
    "SELECT allocated_count FROM centre_capacity WHERE centre_id = $1",
    [testFixture.centreIds[0]],
  );
  assert.equal(capRes.rows[0].allocated_count, 1);

  // Enforce RBAC & candidate isolation when AUTH_REQUIRED=true
  const token0 = signTestJwt({
    sub: testFixture.candidateIds[0],
    role: "candidate",
    candidateId: testFixture.candidateIds[0],
  });
  const token1 = signTestJwt({
    sub: testFixture.candidateIds[1],
    role: "candidate",
    candidateId: testFixture.candidateIds[1],
  });
  const staffToken = signTestJwt({ sub: "staff:admin", role: "admin", username: "admin" });

  const prevAuth = process.env.AUTH_REQUIRED;
  process.env.AUTH_REQUIRED = "true";
  try {
    assert.equal(
      (await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[1]}`)).status,
      401,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[1]}`, {
          headers: { authorization: `Bearer ${token0}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[1]}/history`, {
          headers: { authorization: `Bearer ${token0}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(
          `${baseUrl}/api/allocations/candidates/${testFixture.candidateIds[1]}/projection`,
          {
            headers: { authorization: `Bearer ${token0}` },
          },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/allocations/run`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token0}`,
          },
          body: JSON.stringify({ examId: testFixture.examId }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/allocations/${testFixture.candidateIds[1]}`, {
          headers: { authorization: `Bearer ${token1}` },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/allocations/runs`, {
          headers: { authorization: `Bearer ${staffToken}` },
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
