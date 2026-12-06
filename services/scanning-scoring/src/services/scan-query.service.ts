import { desc, eq } from "drizzle-orm";
import { db } from "../db";
import { scannedSheets, scoringResults } from "../schema";

export async function getSheetStatus(sheetId: string) {
  const [sheet] = await db
    .select({
      sheetId: scannedSheets.id,
      candidateId: scannedSheets.candidateId,
      objectStorageKey: scannedSheets.objectStorageKey,
      imageSha256: scannedSheets.imageSha256,
      answerKeyVersion: scannedSheets.answerKeyVersion,
      uploadStatus: scannedSheets.uploadStatus,
      uploadedAt: scannedSheets.uploadedAt,
      processedAt: scannedSheets.processedAt,
      processingAttempts: scannedSheets.processingAttempts,
      nextAttemptAt: scannedSheets.nextAttemptAt,
    })
    .from(scannedSheets)
    .where(eq(scannedSheets.id, sheetId))
    .limit(1);

  return sheet ?? null;
}

export async function getCandidateResults(candidateId: string) {
  return db
    .select({
      id: scoringResults.id,
      scannedSheetId: scoringResults.scannedSheetId,
      answerKeyVersion: scoringResults.answerKeyVersion,
      correctCount: scoringResults.correctCount,
      wrongCount: scoringResults.wrongCount,
      blankCount: scoringResults.blankCount,
      droppedCount: scoringResults.droppedCount,
      rawMarks: scoringResults.rawMarks,
      createdAt: scoringResults.createdAt,
    })
    .from(scoringResults)
    .where(eq(scoringResults.candidateId, candidateId))
    .orderBy(desc(scoringResults.createdAt), desc(scoringResults.id));
}

export async function listScannedSheets() {
  return db
    .select({
      sheetId: scannedSheets.id,
      candidateId: scannedSheets.candidateId,
      allocationId: scannedSheets.allocationId,
      examId: scannedSheets.examId,
      shiftId: scannedSheets.shiftId,
      answerKeyVersion: scannedSheets.answerKeyVersion,
      objectStorageKey: scannedSheets.objectStorageKey,
      imageSha256: scannedSheets.imageSha256,
      uploadStatus: scannedSheets.uploadStatus,
      processingAttempts: scannedSheets.processingAttempts,
      uploadedAt: scannedSheets.uploadedAt,
      processedAt: scannedSheets.processedAt,
      traceId: scannedSheets.traceId,
    })
    .from(scannedSheets)
    .orderBy(desc(scannedSheets.uploadedAt))
    .limit(200);
}

export async function listScoringResults() {
  return db
    .select({
      id: scoringResults.id,
      scannedSheetId: scoringResults.scannedSheetId,
      candidateId: scoringResults.candidateId,
      answerKeyVersion: scoringResults.answerKeyVersion,
      correctCount: scoringResults.correctCount,
      wrongCount: scoringResults.wrongCount,
      blankCount: scoringResults.blankCount,
      droppedCount: scoringResults.droppedCount,
      rawMarks: scoringResults.rawMarks,
      traceId: scoringResults.traceId,
      createdAt: scoringResults.createdAt,
    })
    .from(scoringResults)
    .orderBy(desc(scoringResults.createdAt))
    .limit(200);
}
