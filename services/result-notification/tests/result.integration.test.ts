import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { app } from "../src/app";
import { deleteCachedKeys, getCachedJson } from "../src/cache/redis";
import { db, pool } from "../src/db";
import type { ScoreCompletedEvent } from "../src/events";
import {
  inboxEvents,
  normalizationVersions,
  normalizedResults,
  notificationAttempts,
  notificationRecords,
  rawScoringResults,
  resultRevisionCandidates,
  resultRevisions,
  resultRevisionShifts,
  resultOutboxEvents,
} from "../src/schema";
import {
  createResultRevision,
  getResultRevision,
  processScoreCompletedEvent,
  publishResultRevision,
} from "../src/services/revision.service";
import {
  assertRevisionMatchesManifest,
  buildScoredResultManifest,
} from "../src/services/manifest.service";
import {
  getCandidateRevisionExplanations,
  getLatestCandidateResults,
} from "../src/services/result-query.service";

type Fixture = {
  examId: string;
  revisionIds: string[];
  eventIds: string[];
  candidateIds: string[];
  sheetIds: string[];
  shiftIds: string[];
  notificationIds?: string[];
};

const fixtures: Fixture[] = [];

test("builds the manifest from the current allocation, final key, actual profile, sheet, and persisted score", () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const candidateId = randomUUID();
  const allocationId = randomUUID();
  const sheetId = randomUUID();
  const resultId = randomUUID();
  const scoredAt = new Date("2026-12-06T12:00:00.000Z");
  const manifest = buildScoredResultManifest(examId, {
    examIds: [examId],
    shifts: [{ id: shiftId, examId }],
    projections: [{
      candidateId,
      applicantId: 111,
      dateOfBirth: "1999-05-15",
    }],
    allocations: [{ id: allocationId, candidateId, shiftId }],
    applicants: [{
      candidateId,
      mobile: "+918074483876",
      dateOfBirth: "1999-05-15",
    }],
    answerKeys: [{ examId, shiftId, version: 1, questionCount: 150 }],
    sheets: [{
      sheetId,
      candidateId,
      allocationId,
      examId,
      shiftId,
      answerKeyVersion: 1,
      uploadStatus: "processed",
    }],
    rawScores: [{
      id: resultId,
      sheetId,
      candidateId,
      examId,
      shiftId,
      answerKeyVersion: 1,
      correctCount: 135,
      wrongCount: 0,
      blankCount: 15,
      droppedCount: 0,
      rawMarks: 135,
      traceId: randomUUID(),
      scoredAt,
    }],
  });

  assert.equal(manifest.complete, true);
  assert.equal(manifest.expectedCandidates, 1);
  assert.equal(manifest.scoredCandidates, 1);
  assert.equal(manifest.shifts[0]?.shiftId, shiftId);
  assert.equal(manifest.shifts[0]?.answerKeyVersion, 1);
  assert.deepEqual(manifest.shifts[0]?.candidates[0], {
    candidateId,
    sheetId,
    mobile: "+918074483876",
    dateOfBirth: "1999-05-15",
    scoring: {
      rawScoringResultId: resultId,
      correctCount: 135,
      wrongCount: 0,
      blankCount: 15,
      droppedCount: 0,
      rawMarks: 135,
      scoredAt,
    },
  });
});

test("does not mark an older-key score complete when a newer final key exists", () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const candidateId = randomUUID();
  const allocationId = randomUUID();
  const sheetId = randomUUID();
  const manifest = buildScoredResultManifest(examId, {
    examIds: [examId],
    shifts: [{ id: shiftId, examId }],
    projections: [{
      candidateId,
      applicantId: 112,
      dateOfBirth: "1999-05-15",
    }],
    allocations: [{ id: allocationId, candidateId, shiftId }],
    applicants: [{
      candidateId,
      mobile: "+918074483877",
      dateOfBirth: "1999-05-15",
    }],
    answerKeys: [
      { examId, shiftId, version: 1, questionCount: 150 },
      { examId, shiftId, version: 2, questionCount: 150 },
    ],
    sheets: [{
      sheetId,
      candidateId,
      allocationId,
      examId,
      shiftId,
      answerKeyVersion: 1,
      uploadStatus: "processed",
    }],
    rawScores: [{
      id: randomUUID(),
      sheetId,
      candidateId,
      examId,
      shiftId,
      answerKeyVersion: 1,
      correctCount: 150,
      wrongCount: 0,
      blankCount: 0,
      droppedCount: 0,
      rawMarks: 150,
      traceId: randomUUID(),
      scoredAt: new Date("2026-12-06T12:00:00.000Z"),
    }],
  });

  assert.equal(manifest.complete, false);
  assert.equal(manifest.expectedCandidates, 1);
  assert.equal(manifest.scoredCandidates, 0);
  assert.equal(manifest.missing[0]?.reason, "final-key-sheet-missing");
  assert.throws(
    () =>
      assertRevisionMatchesManifest(
        {
          examId,
          reason: "Test incomplete manifest",
          normalizationVersion: 1,
          scheduledAt: null,
          shifts: [{
            shiftId,
            answerKeyVersion: 1,
            candidates: [{
              candidateId,
              sheetId,
              mobile: "+918074483877",
              dateOfBirth: "1999-05-15",
            }],
          }],
        },
        manifest,
      ),
    /Revision creation blocked/,
  );
});

after(async () => {
  for (const fixture of fixtures) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await db.transaction(async (tx) => {
          if (fixture.revisionIds.length > 0) {
            await tx
              .delete(resultOutboxEvents)
              .where(inArray(resultOutboxEvents.aggregateId, fixture.revisionIds));
          }

          const lockedByRevision =
            fixture.revisionIds.length > 0
              ? await tx
                  .select({ id: notificationRecords.id })
                  .from(notificationRecords)
                  .where(inArray(notificationRecords.resultRevisionId, fixture.revisionIds))
                  .for("update")
              : [];
          const lockedByIds = fixture.notificationIds?.length
            ? await tx
                .select({ id: notificationRecords.id })
                .from(notificationRecords)
                .where(inArray(notificationRecords.id, fixture.notificationIds))
                .for("update")
            : [];
          const notificationIdsToDelete = Array.from(
            new Set([
              ...lockedByRevision.map((row) => row.id),
              ...lockedByIds.map((row) => row.id),
            ]),
          );
          if (notificationIdsToDelete.length > 0) {
            await tx
              .delete(notificationAttempts)
              .where(inArray(notificationAttempts.notificationId, notificationIdsToDelete));
            await tx
              .delete(notificationRecords)
              .where(inArray(notificationRecords.id, notificationIdsToDelete));
          }
          const revisions =
            fixture.revisionIds.length > 0
              ? await tx
                  .select({
                    id: resultRevisions.id,
                    normalizationVersionId: resultRevisions.normalizationVersionId,
                  })
                  .from(resultRevisions)
                  .where(inArray(resultRevisions.id, fixture.revisionIds))
                  .for("update")
              : [];
          if (fixture.revisionIds.length > 0) {
            await tx
              .delete(normalizedResults)
              .where(inArray(normalizedResults.resultRevisionId, fixture.revisionIds));
            await tx
              .delete(resultRevisionCandidates)
              .where(inArray(resultRevisionCandidates.resultRevisionId, fixture.revisionIds));
            await tx
              .delete(resultRevisionShifts)
              .where(inArray(resultRevisionShifts.resultRevisionId, fixture.revisionIds));
            await tx
              .delete(resultRevisions)
              .where(inArray(resultRevisions.id, fixture.revisionIds));
          }
          if (revisions.length > 0) {
            await tx
              .delete(normalizationVersions)
              .where(
                inArray(
                  normalizationVersions.id,
                  revisions.map((revision) => revision.normalizationVersionId),
                ),
              );
          }
          if (fixture.sheetIds.length > 0) {
            await tx
              .delete(rawScoringResults)
              .where(inArray(rawScoringResults.sheetId, fixture.sheetIds));
          }
          if (fixture.eventIds.length > 0) {
            await tx
              .delete(inboxEvents)
              .where(inArray(inboxEvents.eventId, fixture.eventIds));
          }
        });
        break;
      } catch (error) {
        const pgCode =
          typeof error === "object" &&
          error !== null &&
          "cause" in error &&
          typeof error.cause === "object" &&
          error.cause !== null &&
          "code" in error.cause
            ? error.cause.code
            : undefined;
        if (pgCode === "23503" && attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        throw error;
      }
    }
  }
  await pool.end();
});

function makeEvent(input: {
  eventId: string;
  traceId: string;
  sheetId: string;
  candidateId: string;
  examId: string;
  shiftId: string;
  answerKeyVersion: number;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
}): ScoreCompletedEvent {
  return {
    eventId: input.eventId,
    eventType: "sheet.score-completed",
    schemaVersion: 1,
    traceId: input.traceId,
    aggregateId: input.sheetId,
    occurredAt: new Date().toISOString(),
    payload: {
      sheetId: input.sheetId,
      candidateId: input.candidateId,
      examId: input.examId,
      shiftId: input.shiftId,
      answerKeyVersion: input.answerKeyVersion,
      correctCount: input.correctCount,
      wrongCount: input.wrongCount,
      blankCount: input.blankCount,
      droppedCount: 0,
      rawMarks: input.correctCount - input.wrongCount * 0.25,
    },
  };
}

test("blocks incomplete publication, processes score events once, and preserves numbered revisions", async () => {
  const fixture: Fixture = {
    examId: randomUUID(),
    revisionIds: [],
    eventIds: [],
    candidateIds: Array.from({ length: 5 }, () => randomUUID()),
    sheetIds: Array.from({ length: 5 }, () => randomUUID()),
    shiftIds: [randomUUID(), randomUUID()],
    notificationIds: [],
  };
  fixtures.push(fixture);

  const scoreInputs = [
    { shiftIndex: 0, correctCount: 40, wrongCount: 0, blankCount: 110, dateOfBirth: "2001-01-01" },
    { shiftIndex: 0, correctCount: 40, wrongCount: 0, blankCount: 110, dateOfBirth: "1998-01-01" },
    { shiftIndex: 0, correctCount: 41, wrongCount: 4, blankCount: 105, dateOfBirth: "1990-01-01" },
    { shiftIndex: 1, correctCount: 100, wrongCount: 0, blankCount: 50, dateOfBirth: "2000-01-01" },
    { shiftIndex: 1, correctCount: 80, wrongCount: 0, blankCount: 70, dateOfBirth: "2000-01-02" },
  ];
  const shifts = fixture.shiftIds.map((shiftId, shiftIndex) => ({
    shiftId,
    answerKeyVersion: 1,
    candidates: scoreInputs.flatMap((score, index) =>
      score.shiftIndex === shiftIndex
        ? [{
            candidateId: fixture.candidateIds[index],
            sheetId: fixture.sheetIds[index],
            mobile: `+1415555012${index}`,
            dateOfBirth: score.dateOfBirth,
          }]
        : [],
    ),
  }));
  const revisionInput = {
    examId: fixture.examId,
    reason: "Initial final result",
    normalizationVersion: 1,
    scheduledAt: null,
    shifts,
  };

  const firstRevision = await createResultRevision(revisionInput);
  fixture.revisionIds.push(firstRevision.revisionId);
  assert.equal(firstRevision.status, "collecting");
  await assert.rejects(
    publishResultRevision(firstRevision.revisionId),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 409,
  );
  assert.deepEqual(await getLatestCandidateResults(fixture.candidateIds[0]), []);

  const events = scoreInputs.map((score, index) => {
    const eventId = randomUUID();
    fixture.eventIds.push(eventId);
    return makeEvent({
      eventId,
      traceId: randomUUID(),
      sheetId: fixture.sheetIds[index],
      candidateId: fixture.candidateIds[index],
      examId: fixture.examId,
      shiftId: fixture.shiftIds[score.shiftIndex],
      answerKeyVersion: 1,
      correctCount: score.correctCount,
      wrongCount: score.wrongCount,
      blankCount: score.blankCount,
    });
  });

  for (const event of events) {
    assert.equal((await processScoreCompletedEvent(event)).duplicate, false);
    assert.equal((await processScoreCompletedEvent(event)).duplicate, true);
  }

  const published = await publishResultRevision(firstRevision.revisionId);
  assert.equal(published.status, "published");
  const resultRows = await db
    .select({
      candidateId: resultRevisionCandidates.candidateId,
      rank: normalizedResults.meritRank,
      normalizedMarks: normalizedResults.normalizedMarks,
    })
    .from(normalizedResults)
    .innerJoin(
      resultRevisionCandidates,
      eq(resultRevisionCandidates.id, normalizedResults.revisionCandidateId),
    )
    .where(eq(normalizedResults.resultRevisionId, firstRevision.revisionId))
    .orderBy(normalizedResults.meritRank);
  assert.deepEqual(
    resultRows.map((row) => row.candidateId),
    [
      fixture.candidateIds[3],
      fixture.candidateIds[1],
      fixture.candidateIds[0],
      fixture.candidateIds[2],
      fixture.candidateIds[4],
    ],
  );
  assert.deepEqual(resultRows.map((row) => row.rank), [1, 2, 3, 4, 5]);
  assert.equal(resultRows[1].normalizedMarks, resultRows[2].normalizedMarks);

  const secondRevision = await createResultRevision({
    ...revisionInput,
    reason: "Correction after review",
  });
  fixture.revisionIds.push(secondRevision.revisionId);
  assert.equal(secondRevision.revisionNumber, 2);
  assert.equal(secondRevision.status, "ready");
  const secondPublished = await publishResultRevision(secondRevision.revisionId);
  assert.equal(secondPublished.status, "published");

  const latest = await getLatestCandidateResults(fixture.candidateIds[0]);
  assert.equal(latest[0]?.revisionNumber, 2);
  const secondDetails = await getResultRevision(secondRevision.revisionId);
  assert.equal(secondDetails?.reason, "Correction after review");
  assert.equal(secondDetails?.status, "published");

  const explanations = await getCandidateRevisionExplanations({
    examId: fixture.examId,
    candidateId: fixture.candidateIds[0],
  });
  assert.equal(explanations.length, 2);
  assert.equal(explanations[1].previousRevisionNumber, 1);
  assert.equal(explanations[1].sheetId, fixture.sheetIds[0]);
});

test("does not satisfy a final-key manifest with a score from an older answer-key version", async () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const candidateId = randomUUID();
  const sheetId = randomUUID();
  const eventId = randomUUID();
  const fixture: Fixture = {
    examId,
    revisionIds: [],
    eventIds: [eventId],
    candidateIds: [candidateId],
    sheetIds: [sheetId],
    shiftIds: [shiftId],
    notificationIds: [],
  };
  fixtures.push(fixture);
  const revision = await createResultRevision({
    examId,
    reason: "Final key version",
    normalizationVersion: 1,
    scheduledAt: null,
    shifts: [{
      shiftId,
      answerKeyVersion: 2,
      candidates: [{
        candidateId,
        sheetId,
        mobile: "+14155550123",
        dateOfBirth: "2000-01-01",
      }],
    }],
  });
  fixture.revisionIds.push(revision.revisionId);

  await processScoreCompletedEvent(makeEvent({
    eventId,
    traceId: randomUUID(),
    sheetId,
    candidateId,
    examId,
    shiftId,
    answerKeyVersion: 1,
    correctCount: 150,
    wrongCount: 0,
    blankCount: 0,
  }));
  await assert.rejects(
    publishResultRevision(revision.revisionId),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 409,
  );
  const [unlinked] = await db
    .select({ rawScoringResultId: resultRevisionCandidates.rawScoringResultId })
    .from(resultRevisionCandidates)
    .where(
      and(
        eq(resultRevisionCandidates.resultRevisionId, revision.revisionId),
        eq(resultRevisionCandidates.candidateId, candidateId),
      ),
    );
  assert.equal(unlinked?.rawScoringResultId, null);
});

test("does not publish a complete revision before its scheduled publication time", async () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const candidateId = randomUUID();
  const sheetId = randomUUID();
  const eventId = randomUUID();
  const fixture: Fixture = {
    examId,
    revisionIds: [],
    eventIds: [eventId],
    candidateIds: [candidateId],
    sheetIds: [sheetId],
    shiftIds: [shiftId],
    notificationIds: [],
  };
  fixtures.push(fixture);
  const revision = await createResultRevision({
    examId,
    reason: "Announced result time",
    normalizationVersion: 1,
    scheduledAt: new Date(Date.now() + 60_000),
    shifts: [{
      shiftId,
      answerKeyVersion: 1,
      candidates: [{
        candidateId,
        sheetId,
        mobile: "+14155550123",
        dateOfBirth: "2000-01-01",
      }],
    }],
  });
  fixture.revisionIds.push(revision.revisionId);
  await processScoreCompletedEvent(makeEvent({
    eventId,
    traceId: randomUUID(),
    sheetId,
    candidateId,
    examId,
    shiftId,
    answerKeyVersion: 1,
    correctCount: 150,
    wrongCount: 0,
    blankCount: 0,
  }));

  await assert.rejects(
    publishResultRevision(revision.revisionId),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 409,
  );
  assert.equal((await getResultRevision(revision.revisionId))?.status, "ready");
});

function signResultTestJwt(claims: Record<string, unknown>): string {
  const secret = process.env.AUTH_JWT_SECRET ?? "parikshahub-local-dev-secret-change-in-prod";
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

test("enforces result traceability, publication immutability, Redis cache invalidation, and RBAC (Invariants 5, 6, 7 & 10)", async () => {
  const examId = randomUUID();
  const shiftId = randomUUID();
  const candidateId = randomUUID();
  const otherCandidateId = randomUUID();
  const sheetId = randomUUID();
  const event1Id = randomUUID();
  const event2Id = randomUUID();
  const fixture: Fixture = {
    examId,
    revisionIds: [],
    eventIds: [event1Id, event2Id],
    candidateIds: [candidateId],
    sheetIds: [sheetId],
    shiftIds: [shiftId],
    notificationIds: [],
  };
  fixtures.push(fixture);

  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not bind result test server");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const rev1 = await createResultRevision({
      examId,
      reason: "Initial publication v1",
      normalizationVersion: 1,
      scheduledAt: null,
      shifts: [{
        shiftId,
        answerKeyVersion: 1,
        candidates: [{
          candidateId,
          sheetId,
          mobile: "+919876543210",
          dateOfBirth: "2000-01-01",
        }],
      }],
    });
    fixture.revisionIds.push(rev1.revisionId);

    await processScoreCompletedEvent(makeEvent({
      eventId: event1Id,
      traceId: randomUUID(),
      sheetId,
      candidateId,
      examId,
      shiftId,
      answerKeyVersion: 1,
      correctCount: 90,
      wrongCount: 4,
      blankCount: 56,
    }));

    // Before publication: candidate endpoints & merit list return empty / 404 (Invariant 6)
    assert.deepEqual(await getLatestCandidateResults(candidateId), []);
    assert.equal(
      (await fetch(`${baseUrl}/api/results/exams/${examId}/revisions/1/merit-list`)).status,
      404,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/results/exams/${examId}/revisions/1/candidates/${candidateId}`)).status,
      404,
    );

    // Publish revision 1
    await publishResultRevision(rev1.revisionId);

    // Re-publishing already published revision fails with 409 (Invariant 7)
    await assert.rejects(
      publishResultRevision(rev1.revisionId),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        error.statusCode === 409,
    );

    // Populate Redis cache for latest candidate results
    const v1Latest = await getLatestCandidateResults(candidateId);
    assert.equal(v1Latest.length, 1);
    assert.equal(v1Latest[0].revisionNumber, 1);
    assert.equal(v1Latest[0].sheetId, sheetId);
    assert.equal(v1Latest[0].answerKeyVersion, 1);
    assert.equal(v1Latest[0].normalizationVersion, 1);
    assert.ok(v1Latest[0].rawScoringResultId);

    const cachedAfterV1 = await getCachedJson<Array<{ revisionNumber: number }>>(
      `result:latest:${candidateId}`,
    );
    if (cachedAfterV1) {
      assert.equal(cachedAfterV1[0]?.revisionNumber, 1);
    }

    // Score v2 and publish revision 2 -> invalidates result:latest cache, keeps rev 1 immutable
    await processScoreCompletedEvent(makeEvent({
      eventId: event2Id,
      traceId: randomUUID(),
      sheetId,
      candidateId,
      examId,
      shiftId,
      answerKeyVersion: 2,
      correctCount: 94,
      wrongCount: 0,
      blankCount: 56,
    }));
    const rev2 = await createResultRevision({
      examId,
      reason: "Revised after 3 key changes & 1 dropped question",
      normalizationVersion: 2,
      scheduledAt: null,
      shifts: [{
        shiftId,
        answerKeyVersion: 2,
        candidates: [{
          candidateId,
          sheetId,
          mobile: "+919876543210",
          dateOfBirth: "2000-01-01",
        }],
      }],
    });
    fixture.revisionIds.push(rev2.revisionId);
    await publishResultRevision(rev2.revisionId);

    // Cache key was invalidated on publish
    assert.equal(await getCachedJson(`result:latest:${candidateId}`), null);

    const ownerToken = signResultTestJwt({ sub: candidateId, role: "candidate", candidateId });
    const otherToken = signResultTestJwt({
      sub: otherCandidateId,
      role: "candidate",
      candidateId: otherCandidateId,
    });
    const controllerToken = signResultTestJwt({
      sub: "staff:controller",
      role: "controller",
      username: "controller",
    });

    const prevAuth = process.env.AUTH_REQUIRED;
    process.env.AUTH_REQUIRED = "true";
    try {
      // Unauthenticated rejected (401)
      assert.equal(
        (await fetch(`${baseUrl}/api/results/candidates/${candidateId}`)).status,
        401,
      );
      // Other candidate blocked (403)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/results/candidates/${candidateId}`, {
            headers: { authorization: `Bearer ${otherToken}` },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/results/exams/${examId}/candidates/${candidateId}/revisions`, {
            headers: { authorization: `Bearer ${otherToken}` },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/notifications/candidates/${candidateId}`, {
            headers: { authorization: `Bearer ${otherToken}` },
          })
        ).status,
        403,
      );
      // Candidate blocked from staff endpoints (403)
      assert.equal(
        (
          await fetch(`${baseUrl}/api/result-revisions`, {
            headers: { authorization: `Bearer ${ownerToken}` },
          })
        ).status,
        403,
      );

      // Owner sees v2 as latest, while v1 remains immutable at /revisions/1
      const latestRes = await fetch(`${baseUrl}/api/results/candidates/${candidateId}`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(latestRes.status, 200);
      const latestBody = (await latestRes.json()) as {
        results: Array<{ revisionNumber: number; rawMarks: number; answerKeyVersion: number }>;
      };
      assert.equal(latestBody.results[0].revisionNumber, 2);
      assert.equal(latestBody.results[0].rawMarks, 94);
      assert.equal(latestBody.results[0].answerKeyVersion, 2);

      const v1Res = await fetch(
        `${baseUrl}/api/results/exams/${examId}/revisions/1/candidates/${candidateId}`,
        { headers: { authorization: `Bearer ${ownerToken}` } },
      );
      assert.equal(v1Res.status, 200);
      const v1Body = (await v1Res.json()) as {
        revisionNumber: number;
        rawMarks: number;
        reason: string;
        answerKeyVersion: number;
      };
      assert.equal(v1Body.revisionNumber, 1);
      assert.equal(v1Body.rawMarks, 89);
      assert.equal(v1Body.reason, "Initial publication v1");
      assert.equal(v1Body.answerKeyVersion, 1);

      // Controller can list revisions
      const listRevRes = await fetch(`${baseUrl}/api/result-revisions`, {
        headers: { authorization: `Bearer ${controllerToken}` },
      });
      assert.equal(listRevRes.status, 200);
    } finally {
      if (prevAuth === undefined) {
        delete process.env.AUTH_REQUIRED;
      } else {
        process.env.AUTH_REQUIRED = prevAuth;
      }
      await deleteCachedKeys([
        `result:latest:${candidateId}`,
        `result:rev:${examId}:1:${candidateId}`,
        `result:rev:${examId}:2:${candidateId}`,
        `result:merit:${examId}:1`,
        `result:merit:${examId}:2`,
      ]);
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
