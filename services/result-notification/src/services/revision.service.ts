import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  max,
  sql,
} from "drizzle-orm";
import { deleteCachedKeys } from "../cache/redis";
import { db } from "../db";
import {
  PermanentResultEventError,
  ResultServiceError,
} from "../errors";
import { normalizeAndRank } from "../normalization";
import {
  normalizationVersions,
  inboxEvents,
  normalizedResults,
  rawScoringResults,
  resultOutboxEvents,
  resultRevisionCandidates,
  resultRevisions,
  resultRevisionShifts,
} from "../schema";
import type { ResultPublishedEvent, ScoreCompletedEvent } from "../events";

export type ResultRevisionInput = {
  examId: string;
  reason: string;
  normalizationVersion: number;
  scheduledAt: Date | null;
  shifts: Array<{
    shiftId: string;
    answerKeyVersion: number;
    candidates: Array<{
      candidateId: string;
      sheetId: string;
      mobile: string;
      dateOfBirth: string;
    }>;
  }>;
};

function rawResultMatchesEvent(
  row: typeof rawScoringResults.$inferSelect,
  event: ScoreCompletedEvent,
): boolean {
  return (
    row.sheetId === event.payload.sheetId &&
    row.candidateId === event.payload.candidateId &&
    row.examId === event.payload.examId &&
    row.shiftId === event.payload.shiftId &&
    row.answerKeyVersion === event.payload.answerKeyVersion &&
    row.correctCount === event.payload.correctCount &&
    row.wrongCount === event.payload.wrongCount &&
    row.blankCount === event.payload.blankCount &&
    row.droppedCount === event.payload.droppedCount &&
    row.rawMarks === event.payload.rawMarks
  );
}

export async function createResultRevision(input: ResultRevisionInput) {
  return db.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${input.examId})::bigint)`,
    );

    const [existingNormalizationVersion] = await transaction
      .insert(normalizationVersions)
      .values({
        examId: input.examId,
        version: input.normalizationVersion,
      })
      .onConflictDoNothing()
      .returning();

    let normalizationVersion = existingNormalizationVersion;
    if (!normalizationVersion) {
      [normalizationVersion] = await transaction
        .select()
        .from(normalizationVersions)
        .where(
          and(
            eq(normalizationVersions.examId, input.examId),
            eq(normalizationVersions.version, input.normalizationVersion),
          ),
        )
        .limit(1);
    }
    if (!normalizationVersion) {
      throw new Error("Normalization version could not be created or loaded.");
    }

    const [latestRevision] = await transaction
      .select({ revisionNumber: max(resultRevisions.revisionNumber) })
      .from(resultRevisions)
      .where(eq(resultRevisions.examId, input.examId));
    const revisionNumber = Number(latestRevision?.revisionNumber ?? 0) + 1;
    const [revision] = await transaction
      .insert(resultRevisions)
      .values({
        examId: input.examId,
        revisionNumber,
        normalizationVersionId: normalizationVersion.id,
        reason: input.reason,
        scheduledAt: input.scheduledAt,
      })
      .returning();
    if (!revision) {
      throw new Error("Result revision could not be created.");
    }

    const shiftRows = await transaction
      .insert(resultRevisionShifts)
      .values(
        input.shifts.map((shift) => ({
          resultRevisionId: revision.id,
          shiftId: shift.shiftId,
          answerKeyVersion: shift.answerKeyVersion,
          expectedCandidateCount: shift.candidates.length,
        })),
      )
      .returning();

    const shiftsById = new Map(shiftRows.map((shift) => [shift.shiftId, shift]));
    const answerKeyVersions = [
      ...new Set(input.shifts.map((shift) => shift.answerKeyVersion)),
    ];
    const knownRawResults = await transaction
      .select()
      .from(rawScoringResults)
      .where(
        and(
          eq(rawScoringResults.examId, input.examId),
          inArray(rawScoringResults.answerKeyVersion, answerKeyVersions),
        ),
      );
    const rawResultsByCandidateAndSheet = new Map(
      knownRawResults.map((rawResult) => [
        `${rawResult.candidateId}:${rawResult.sheetId}:${rawResult.shiftId}:${rawResult.answerKeyVersion}`,
        rawResult,
      ]),
    );

    const candidateRows = input.shifts.flatMap((shift) => {
      const revisionShift = shiftsById.get(shift.shiftId);
      if (!revisionShift) {
        throw new Error(`Result revision shift ${shift.shiftId} was not inserted.`);
      }

      return shift.candidates.map((candidate) => {
        const rawResult = rawResultsByCandidateAndSheet.get(
          `${candidate.candidateId}:${candidate.sheetId}:${shift.shiftId}:${shift.answerKeyVersion}`,
        );
        return {
          resultRevisionId: revision.id,
          revisionShiftId: revisionShift.id,
          candidateId: candidate.candidateId,
          sheetId: candidate.sheetId,
          mobile: candidate.mobile,
          dateOfBirth: candidate.dateOfBirth,
          rawScoringResultId: rawResult?.id ?? null,
        };
      });
    });

    await transaction.insert(resultRevisionCandidates).values(candidateRows);
    const pendingCandidates = candidateRows.some(
      (candidate) => candidate.rawScoringResultId === null,
    );
    const status = pendingCandidates ? "collecting" : "ready";
    if (!pendingCandidates) {
      await transaction
        .update(resultRevisions)
        .set({ status })
        .where(eq(resultRevisions.id, revision.id));
    }

    return {
      revisionId: revision.id,
      examId: revision.examId,
      revisionNumber: revision.revisionNumber,
      normalizationVersion: input.normalizationVersion,
      reason: revision.reason,
      status,
      expectedCandidates: candidateRows.length,
      pendingCandidates: candidateRows.filter(
        (candidate) => candidate.rawScoringResultId === null,
      ).length,
    };
  });
}

export async function processScoreCompletedEvent(
  event: ScoreCompletedEvent,
): Promise<{ duplicate: boolean; linkedRevisions: number }> {
  return db.transaction(async (transaction) => {
    const [received] = await transaction
      .insert(inboxEvents)
      .values({
        eventId: event.eventId,
        eventType: event.eventType,
        traceId: event.traceId,
      })
      .onConflictDoNothing()
      .returning({ eventId: inboxEvents.eventId });

    if (!received) {
      return { duplicate: true, linkedRevisions: 0 };
    }

    let [rawResult] = await transaction
      .select()
      .from(rawScoringResults)
      .where(
        and(
          eq(rawScoringResults.sheetId, event.payload.sheetId),
          eq(rawScoringResults.answerKeyVersion, event.payload.answerKeyVersion),
        ),
      )
      .for("update")
      .limit(1);

    if (rawResult) {
      if (!rawResultMatchesEvent(rawResult, event)) {
        throw new PermanentResultEventError(
          "A different raw score already exists for this sheet and answer-key version.",
        );
      }
    } else {
      [rawResult] = await transaction
        .insert(rawScoringResults)
        .values({
          sourceEventId: event.eventId,
          sheetId: event.payload.sheetId,
          candidateId: event.payload.candidateId,
          examId: event.payload.examId,
          shiftId: event.payload.shiftId,
          answerKeyVersion: event.payload.answerKeyVersion,
          correctCount: event.payload.correctCount,
          wrongCount: event.payload.wrongCount,
          blankCount: event.payload.blankCount,
          droppedCount: event.payload.droppedCount,
          rawMarks: event.payload.rawMarks,
          traceId: event.traceId,
          scoredAt: new Date(event.occurredAt),
        })
        .returning();
    }
    if (!rawResult) {
      throw new Error("Raw scoring result could not be stored.");
    }

    const matchingCandidates = await transaction
      .select({
        id: resultRevisionCandidates.id,
        resultRevisionId: resultRevisionCandidates.resultRevisionId,
        rawScoringResultId: resultRevisionCandidates.rawScoringResultId,
      })
      .from(resultRevisionCandidates)
      .innerJoin(
        resultRevisions,
        eq(resultRevisions.id, resultRevisionCandidates.resultRevisionId),
      )
      .innerJoin(
        resultRevisionShifts,
        eq(resultRevisionShifts.id, resultRevisionCandidates.revisionShiftId),
      )
      .where(
        and(
          eq(resultRevisionCandidates.candidateId, event.payload.candidateId),
          eq(resultRevisionCandidates.sheetId, event.payload.sheetId),
          eq(resultRevisions.examId, event.payload.examId),
          eq(resultRevisionShifts.shiftId, event.payload.shiftId),
          eq(
            resultRevisionShifts.answerKeyVersion,
            event.payload.answerKeyVersion,
          ),
          eq(resultRevisions.status, "collecting"),
        ),
      )
      .for("update", { of: resultRevisionCandidates });

    const revisionIds = new Set<string>();
    for (const candidate of matchingCandidates) {
      if (
        candidate.rawScoringResultId &&
        candidate.rawScoringResultId !== rawResult.id
      ) {
        throw new PermanentResultEventError(
          "Result revision candidate references a different raw score.",
        );
      }
      if (!candidate.rawScoringResultId) {
        await transaction
          .update(resultRevisionCandidates)
          .set({ rawScoringResultId: rawResult.id })
          .where(eq(resultRevisionCandidates.id, candidate.id));
      }
      revisionIds.add(candidate.resultRevisionId);
    }

    for (const revisionId of revisionIds) {
      const [pending] = await transaction
        .select({ id: resultRevisionCandidates.id })
        .from(resultRevisionCandidates)
        .where(
          and(
            eq(resultRevisionCandidates.resultRevisionId, revisionId),
            isNull(resultRevisionCandidates.rawScoringResultId),
          ),
        )
        .limit(1);

      if (!pending) {
        await transaction
          .update(resultRevisions)
          .set({ status: "ready" })
          .where(
            and(
              eq(resultRevisions.id, revisionId),
              eq(resultRevisions.status, "collecting"),
            ),
          );
      }
    }

    return { duplicate: false, linkedRevisions: revisionIds.size };
  });
}

export async function publishResultRevision(
  revisionId: string,
  traceId = randomUUID(),
) {
  const published = await db.transaction(async (transaction) => {
    const [revision] = await transaction
      .select()
      .from(resultRevisions)
      .where(eq(resultRevisions.id, revisionId))
      .for("update")
      .limit(1);

    if (!revision) {
      throw new ResultServiceError("Result revision not found.", 404);
    }
    if (revision.status === "published") {
      throw new ResultServiceError(
        "This revision is already published; create a numbered revision for changes.",
        409,
      );
    }
    if (revision.scheduledAt && revision.scheduledAt.getTime() > Date.now()) {
      throw new ResultServiceError("This result revision is not scheduled to publish yet.", 409);
    }

    const shifts = await transaction
      .select()
      .from(resultRevisionShifts)
      .where(eq(resultRevisionShifts.resultRevisionId, revision.id))
      .orderBy(asc(resultRevisionShifts.shiftId));
    if (shifts.length === 0) {
      throw new ResultServiceError("The revision has no required exam shifts.", 409);
    }

    const candidateRows = await transaction
      .select({
        revisionCandidateId: resultRevisionCandidates.id,
        candidateId: resultRevisionCandidates.candidateId,
        sheetId: resultRevisionCandidates.sheetId,
        dateOfBirth: resultRevisionCandidates.dateOfBirth,
        rawScoringResultId: resultRevisionCandidates.rawScoringResultId,
        revisionShiftId: resultRevisionShifts.id,
        shiftId: resultRevisionShifts.shiftId,
        answerKeyVersion: resultRevisionShifts.answerKeyVersion,
        expectedCandidateCount: resultRevisionShifts.expectedCandidateCount,
        rawResult: rawScoringResults,
      })
      .from(resultRevisionCandidates)
      .innerJoin(
        resultRevisionShifts,
        eq(resultRevisionShifts.id, resultRevisionCandidates.revisionShiftId),
      )
      .leftJoin(
        rawScoringResults,
        eq(rawScoringResults.id, resultRevisionCandidates.rawScoringResultId),
      )
      .where(eq(resultRevisionCandidates.resultRevisionId, revision.id))
      .for("update", { of: resultRevisionCandidates });

    if (candidateRows.length === 0) {
      throw new ResultServiceError("The revision has no required candidates.", 409);
    }

    const incomplete = candidateRows.some(
      (row) =>
        !row.rawScoringResultId ||
        !row.rawResult ||
        row.rawResult.sheetId !== row.sheetId ||
        row.rawResult.candidateId !== row.candidateId ||
        row.rawResult.examId !== revision.examId ||
        row.rawResult.shiftId !== row.shiftId ||
        row.rawResult.answerKeyVersion !== row.answerKeyVersion,
    );
    if (incomplete) {
      throw new ResultServiceError(
        "Results cannot be published until every required sheet is scored against the final answer key.",
        409,
      );
    }

    for (const shift of shifts) {
      const count = candidateRows.filter(
        (candidate) => candidate.revisionShiftId === shift.id,
      ).length;
      if (count !== shift.expectedCandidateCount) {
        throw new ResultServiceError(
          "The revision candidate manifest is incomplete for a shift.",
          409,
        );
      }
    }

    const rawScores = candidateRows.map((row) => {
      const rawResult = row.rawResult;
      if (!rawResult) {
        throw new ResultServiceError("A required raw result is missing.", 409);
      }
      return {
        candidateId: row.candidateId,
        shiftId: row.shiftId,
        dateOfBirth: row.dateOfBirth,
        rawMarks: rawResult.rawMarks,
        wrongCount: rawResult.wrongCount,
      };
    });
    const normalized = normalizeAndRank(rawScores);

    for (const shift of shifts) {
      const stats = normalized.shifts.get(shift.shiftId);
      if (!stats) {
        throw new ResultServiceError("Shift statistics could not be calculated.", 500);
      }
      await transaction
        .update(resultRevisionShifts)
        .set({
          rawMean: stats.mean,
          rawStandardDeviation: stats.standardDeviation,
        })
        .where(eq(resultRevisionShifts.id, shift.id));
    }

    const candidateIds = new Set(candidateRows.map((row) => row.candidateId));
    const candidateById = new Map(
      candidateRows.map((row) => [row.candidateId, row]),
    );
    const resultValues = normalized.results.map((result) => {
      const candidate = candidateById.get(result.candidateId);
      if (!candidate || !candidate.rawScoringResultId) {
        throw new Error("Normalized result does not match the candidate manifest.");
      }
      return {
        resultRevisionId: revision.id,
        revisionCandidateId: candidate.revisionCandidateId,
        rawScoringResultId: candidate.rawScoringResultId,
        normalizationVersionId: revision.normalizationVersionId,
        normalizedMarks: result.normalizedMarks,
        meritRank: result.meritRank,
      };
    });
    if (resultValues.length !== candidateIds.size) {
      throw new Error("The result manifest contains duplicate candidate identifiers.");
    }
    await transaction.insert(normalizedResults).values(resultValues);

    const publishedAt = new Date();
    const [publishedRevision] = await transaction
      .update(resultRevisions)
      .set({
        status: "published",
        overallMean: normalized.overall.mean,
        overallStandardDeviation: normalized.overall.standardDeviation,
        publishedAt,
      })
      .where(eq(resultRevisions.id, revision.id))
      .returning({
        revisionId: resultRevisions.id,
        examId: resultRevisions.examId,
        revisionNumber: resultRevisions.revisionNumber,
        status: resultRevisions.status,
        publishedAt: resultRevisions.publishedAt,
      });

    if (!publishedRevision) {
      throw new Error("The result revision could not be marked published.");
    }

    const publishedEvent: ResultPublishedEvent = {
      eventId: randomUUID(),
      eventType: "result.published",
      schemaVersion: 1,
      traceId,
      aggregateId: revision.id,
      occurredAt: publishedAt.toISOString(),
      payload: {
        revisionId: revision.id,
        examId: revision.examId,
        revisionNumber: revision.revisionNumber,
      },
    };
    await transaction.insert(resultOutboxEvents).values({
      eventId: publishedEvent.eventId,
      eventType: publishedEvent.eventType,
      traceId,
      aggregateId: revision.id,
      event: publishedEvent,
      occurredAt: publishedAt,
    });

    return {
      ...publishedRevision,
      candidateCount: resultValues.length,
      normalizationVersionId: revision.normalizationVersionId,
      candidateIds: [...candidateIds],
    };
  });

  await deleteCachedKeys(
    published.candidateIds.map((candidateId) => `result:latest:${candidateId}`),
  );
  const { candidateIds: _omitted, ...summary } = published;
  return summary;
}

export async function getResultRevision(revisionId: string) {
  const [revision] = await db
    .select({
      revisionId: resultRevisions.id,
      examId: resultRevisions.examId,
      revisionNumber: resultRevisions.revisionNumber,
      reason: resultRevisions.reason,
      status: resultRevisions.status,
      scheduledAt: resultRevisions.scheduledAt,
      overallMean: resultRevisions.overallMean,
      overallStandardDeviation: resultRevisions.overallStandardDeviation,
      createdAt: resultRevisions.createdAt,
      publishedAt: resultRevisions.publishedAt,
      normalizationVersion: normalizationVersions.version,
      normalizationVersionId: normalizationVersions.id,
    })
    .from(resultRevisions)
    .innerJoin(
      normalizationVersions,
      eq(normalizationVersions.id, resultRevisions.normalizationVersionId),
    )
    .where(eq(resultRevisions.id, revisionId))
    .limit(1);

  if (!revision) {
    return null;
  }

  const shifts = await db
    .select({
      shiftId: resultRevisionShifts.shiftId,
      answerKeyVersion: resultRevisionShifts.answerKeyVersion,
      expectedCandidateCount: resultRevisionShifts.expectedCandidateCount,
      rawMean: resultRevisionShifts.rawMean,
      rawStandardDeviation: resultRevisionShifts.rawStandardDeviation,
    })
    .from(resultRevisionShifts)
    .where(eq(resultRevisionShifts.resultRevisionId, revisionId))
    .orderBy(asc(resultRevisionShifts.shiftId));
  const candidates = await db
    .select({ rawScoringResultId: resultRevisionCandidates.rawScoringResultId })
    .from(resultRevisionCandidates)
    .where(eq(resultRevisionCandidates.resultRevisionId, revisionId));
  const pendingCandidates = candidates.filter(
    (candidate) => candidate.rawScoringResultId === null,
  ).length;

  return {
    ...revision,
    shifts,
    expectedCandidates: candidates.length,
    scoredCandidates: candidates.length - pendingCandidates,
    pendingCandidates,
  };
}

export async function listResultRevisions() {
  const revisions = await db
    .select({
      revisionId: resultRevisions.id,
      examId: resultRevisions.examId,
      revisionNumber: resultRevisions.revisionNumber,
      reason: resultRevisions.reason,
      status: resultRevisions.status,
      scheduledAt: resultRevisions.scheduledAt,
      overallMean: resultRevisions.overallMean,
      overallStandardDeviation: resultRevisions.overallStandardDeviation,
      createdAt: resultRevisions.createdAt,
      publishedAt: resultRevisions.publishedAt,
      normalizationVersion: normalizationVersions.version,
    })
    .from(resultRevisions)
    .innerJoin(
      normalizationVersions,
      eq(normalizationVersions.id, resultRevisions.normalizationVersionId),
    )
    .orderBy(desc(resultRevisions.createdAt), desc(resultRevisions.revisionNumber))
    .limit(50);

  return Promise.all(revisions.map((rev) => getResultRevision(rev.revisionId)));
}

export async function listRawScoringResults() {
  return db
    .select({
      id: rawScoringResults.id,
      sheetId: rawScoringResults.sheetId,
      candidateId: rawScoringResults.candidateId,
      examId: rawScoringResults.examId,
      shiftId: rawScoringResults.shiftId,
      answerKeyVersion: rawScoringResults.answerKeyVersion,
      correctCount: rawScoringResults.correctCount,
      wrongCount: rawScoringResults.wrongCount,
      blankCount: rawScoringResults.blankCount,
      droppedCount: rawScoringResults.droppedCount,
      rawMarks: rawScoringResults.rawMarks,
      traceId: rawScoringResults.traceId,
      scoredAt: rawScoringResults.scoredAt,
    })
    .from(rawScoringResults)
    .orderBy(desc(rawScoringResults.scoredAt))
    .limit(200);
}

export async function listRawScoringResultsForExam(examId: string) {
  return db
    .select({
      id: rawScoringResults.id,
      sheetId: rawScoringResults.sheetId,
      candidateId: rawScoringResults.candidateId,
      examId: rawScoringResults.examId,
      shiftId: rawScoringResults.shiftId,
      answerKeyVersion: rawScoringResults.answerKeyVersion,
      correctCount: rawScoringResults.correctCount,
      wrongCount: rawScoringResults.wrongCount,
      blankCount: rawScoringResults.blankCount,
      droppedCount: rawScoringResults.droppedCount,
      rawMarks: rawScoringResults.rawMarks,
      traceId: rawScoringResults.traceId,
      scoredAt: rawScoringResults.scoredAt,
    })
    .from(rawScoringResults)
    .where(eq(rawScoringResults.examId, examId))
    .orderBy(desc(rawScoringResults.scoredAt));
}
