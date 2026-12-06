import { and, asc, desc, eq } from "drizzle-orm";
import {
  getCachedJson,
  setCachedJson,
} from "../cache/redis";
import { db } from "../db";
import {
  normalizationVersions,
  normalizedResults,
  rawScoringResults,
  resultRevisionCandidates,
  resultRevisions,
  resultRevisionShifts,
} from "../schema";

function publishedResultSelection() {
  return {
    resultId: normalizedResults.id,
    candidateId: resultRevisionCandidates.candidateId,
    sheetId: resultRevisionCandidates.sheetId,
    rawScoringResultId: normalizedResults.rawScoringResultId,
    examId: resultRevisions.examId,
    revisionNumber: resultRevisions.revisionNumber,
    reason: resultRevisions.reason,
    normalizedMarks: normalizedResults.normalizedMarks,
    meritRank: normalizedResults.meritRank,
    answerKeyVersion: resultRevisionShifts.answerKeyVersion,
    normalizationVersion: normalizationVersions.version,
    rawMarks: rawScoringResults.rawMarks,
    correctCount: rawScoringResults.correctCount,
    wrongCount: rawScoringResults.wrongCount,
    blankCount: rawScoringResults.blankCount,
    droppedCount: rawScoringResults.droppedCount,
    publishedAt: resultRevisions.publishedAt,
  };
}

function publishedResultJoins() {
  return db
    .select(publishedResultSelection())
    .from(normalizedResults)
    .innerJoin(
      resultRevisionCandidates,
      eq(resultRevisionCandidates.id, normalizedResults.revisionCandidateId),
    )
    .innerJoin(
      resultRevisions,
      eq(resultRevisions.id, normalizedResults.resultRevisionId),
    )
    .innerJoin(
      resultRevisionShifts,
      eq(resultRevisionShifts.id, resultRevisionCandidates.revisionShiftId),
    )
    .innerJoin(
      normalizationVersions,
      eq(normalizationVersions.id, normalizedResults.normalizationVersionId),
    )
    .innerJoin(
      rawScoringResults,
      eq(rawScoringResults.id, normalizedResults.rawScoringResultId),
    );
}

export async function getLatestCandidateResults(candidateId: string) {
  const cacheKey = `result:latest:${candidateId}`;
  const cached = await getCachedJson<Array<Record<string, unknown>>>(cacheKey);
  if (cached) {
    return cached;
  }

  const rows = await publishedResultJoins()
    .where(
      and(
        eq(resultRevisionCandidates.candidateId, candidateId),
        eq(resultRevisions.status, "published"),
      ),
    )
    .orderBy(
      asc(resultRevisions.examId),
      desc(resultRevisions.revisionNumber),
    );

  const latestByExam = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (!latestByExam.has(row.examId)) {
      latestByExam.set(row.examId, row);
    }
  }
  const results = [...latestByExam.values()];
  if (results.length > 0) {
    await setCachedJson(cacheKey, results, 60);
  }
  return results;
}

export async function getCandidateResultForRevision(input: {
  examId: string;
  candidateId: string;
  revisionNumber: number;
}) {
  const cacheKey = `result:rev:${input.examId}:${input.revisionNumber}:${input.candidateId}`;
  const cached = await getCachedJson<Record<string, unknown>>(cacheKey);
  if (cached) {
    return cached;
  }

  const [result] = await publishedResultJoins()
    .where(
      and(
        eq(resultRevisions.examId, input.examId),
        eq(resultRevisions.revisionNumber, input.revisionNumber),
        eq(resultRevisionCandidates.candidateId, input.candidateId),
        eq(resultRevisions.status, "published"),
      ),
    )
    .limit(1);
  if (result) {
    await setCachedJson(cacheKey, result, 300);
  }
  return result ?? null;
}

export async function getPublishedMeritList(input: {
  examId: string;
  revisionNumber: number;
}) {
  const cacheKey = `result:merit:${input.examId}:${input.revisionNumber}`;
  const cached = await getCachedJson<Array<Record<string, unknown>>>(cacheKey);
  if (cached) {
    return cached;
  }

  const list = await publishedResultJoins()
    .where(
      and(
        eq(resultRevisions.examId, input.examId),
        eq(resultRevisions.revisionNumber, input.revisionNumber),
        eq(resultRevisions.status, "published"),
      ),
    )
    .orderBy(asc(normalizedResults.meritRank));
  if (list.length > 0) {
    await setCachedJson(cacheKey, list, 300);
  }
  return list;
}

export async function getCandidateRevisionExplanations(input: {
  examId: string;
  candidateId: string;
}) {
  const rows = await publishedResultJoins()
    .where(
      and(
        eq(resultRevisions.examId, input.examId),
        eq(resultRevisionCandidates.candidateId, input.candidateId),
        eq(resultRevisions.status, "published"),
      ),
    )
    .orderBy(asc(resultRevisions.revisionNumber));

  return rows.map((row, index) => {
    const prev = index > 0 ? rows[index - 1] : null;
    return {
      ...row,
      previousRevisionNumber: prev?.revisionNumber ?? null,
      previousAnswerKeyVersion: prev?.answerKeyVersion ?? null,
      previousRawMarks: prev?.rawMarks ?? null,
      previousNormalizedMarks: prev?.normalizedMarks ?? null,
      previousMeritRank: prev?.meritRank ?? null,
      rawMarksDelta: prev ? Number((row.rawMarks - prev.rawMarks).toFixed(2)) : 0,
      normalizedMarksDelta: prev
        ? Number((row.normalizedMarks - prev.normalizedMarks).toFixed(2))
        : 0,
      meritRankDelta: prev ? prev.meritRank - row.meritRank : 0,
    };
  });
}
