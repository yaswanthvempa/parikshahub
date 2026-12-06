import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db";
import { PermanentScoringError } from "../errors";
import type {
  SheetScoreCompletedEvent,
  SheetScoreRequestedEvent,
} from "../events";
import {
  answerKeys,
  inboxEvents,
  outboxEvents,
  scannedSheets,
  scoringResults,
} from "../schema";

export type ScoreCounts = {
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  droppedCount: number;
  rawMarks: number;
};

export function calculateRawScore(
  questions: Array<{
    questionNumber: number;
    acceptedAnswers: string[];
    isDropped: boolean;
  }>,
  answers: Record<string, string | null>,
): ScoreCounts {
  if (questions.length !== 150) {
    throw new PermanentScoringError("The selected answer key must contain 150 questions.");
  }

  const result: ScoreCounts = {
    correctCount: 0,
    wrongCount: 0,
    blankCount: 0,
    droppedCount: 0,
    rawMarks: 0,
  };
  const seen = new Set<number>();

  for (const question of questions) {
    const number = question.questionNumber;
    if (number < 1 || number > 150 || seen.has(number)) {
      throw new PermanentScoringError("The answer key has invalid question numbers.");
    }
    seen.add(number);

    if (question.isDropped) {
      result.droppedCount += 1;
      result.rawMarks += 1;
      continue;
    }

    const answer = answers[String(number)];
    if (answer === null || answer === undefined || answer === "") {
      result.blankCount += 1;
    } else if (question.acceptedAnswers.includes(answer)) {
      result.correctCount += 1;
      result.rawMarks += 1;
    } else {
      result.wrongCount += 1;
      result.rawMarks -= 0.25;
    }
  }

  if (seen.size !== 150) {
    throw new PermanentScoringError("The answer key is missing a question.");
  }

  return result;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function parseScoreEvent(value: unknown): SheetScoreRequestedEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PermanentScoringError("Scoring event must be a JSON object.");
  }

  const event = value as Record<string, unknown>;
  if (
    event.eventType !== "sheet.score-requested" ||
    event.schemaVersion !== 1 ||
    !isUuid(event.eventId) ||
    !isUuid(event.traceId) ||
    !isUuid(event.aggregateId) ||
    typeof event.payload !== "object" ||
    event.payload === null ||
    Array.isArray(event.payload)
  ) {
    throw new PermanentScoringError("Scoring event envelope is invalid.");
  }

  const payload = event.payload as Record<string, unknown>;
  if (
    !isUuid(payload.sheetId) ||
    !isUuid(payload.candidateId) ||
    !isUuid(payload.allocationId) ||
    !isUuid(payload.examId) ||
    !isUuid(payload.shiftId) ||
    typeof payload.answerKeyVersion !== "number" ||
    !Number.isInteger(payload.answerKeyVersion) ||
    payload.answerKeyVersion < 1 ||
    event.aggregateId !== payload.sheetId
  ) {
    throw new PermanentScoringError("Scoring event payload is invalid.");
  }

  return value as SheetScoreRequestedEvent;
}

export async function processScoringEvent(
  value: unknown,
): Promise<{ duplicate: boolean; score?: ScoreCounts }> {
  const event = parseScoreEvent(value);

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
      return { duplicate: true };
    }

    const [sheet] = await transaction
      .select()
      .from(scannedSheets)
      .where(eq(scannedSheets.id, event.payload.sheetId))
      .for("update")
      .limit(1);

    if (
      !sheet ||
      sheet.candidateId !== event.payload.candidateId ||
      sheet.allocationId !== event.payload.allocationId ||
      sheet.examId !== event.payload.examId ||
      sheet.shiftId !== event.payload.shiftId ||
      sheet.answerKeyVersion !== event.payload.answerKeyVersion
    ) {
      throw new PermanentScoringError(
        "Scoring event does not match the stored sheet metadata.",
      );
    }

    const [existingResult] = await transaction
      .select({ id: scoringResults.id })
      .from(scoringResults)
      .where(
        and(
          eq(scoringResults.scannedSheetId, sheet.id),
          eq(scoringResults.answerKeyVersion, sheet.answerKeyVersion),
        ),
      )
      .limit(1);

    if (existingResult) {
      await transaction
        .update(scannedSheets)
        .set({
          uploadStatus: "processed",
          processedAt: new Date(),
          nextAttemptAt: null,
        })
        .where(eq(scannedSheets.id, sheet.id));
      return { duplicate: true };
    }

    const questions = await transaction
      .select({
        questionNumber: answerKeys.questionNumber,
        acceptedAnswers: answerKeys.acceptedAnswers,
        isDropped: answerKeys.isDropped,
      })
      .from(answerKeys)
      .where(
        and(
          eq(answerKeys.examId, sheet.examId),
          eq(answerKeys.shiftId, sheet.shiftId),
          eq(answerKeys.version, sheet.answerKeyVersion),
        ),
      )
      .orderBy(asc(answerKeys.questionNumber));

    if (questions.length !== 150) {
      throw new PermanentScoringError(
        "The stored answer key version is missing or incomplete.",
      );
    }

    const score = calculateRawScore(questions, sheet.answers);
    const scoredAt = new Date();
    await transaction.insert(scoringResults).values({
      scannedSheetId: sheet.id,
      candidateId: sheet.candidateId,
      answerKeyVersion: sheet.answerKeyVersion,
      ...score,
      traceId: event.traceId,
    });
    const completedEvent: SheetScoreCompletedEvent = {
      eventId: randomUUID(),
      eventType: "sheet.score-completed",
      schemaVersion: 1,
      traceId: event.traceId,
      aggregateId: sheet.id,
      occurredAt: scoredAt.toISOString(),
      payload: {
        sheetId: sheet.id,
        candidateId: sheet.candidateId,
        examId: sheet.examId,
        shiftId: sheet.shiftId,
        answerKeyVersion: sheet.answerKeyVersion,
        ...score,
      },
    };
    await transaction.insert(outboxEvents).values({
      eventId: completedEvent.eventId,
      eventType: completedEvent.eventType,
      traceId: completedEvent.traceId,
      aggregateId: completedEvent.aggregateId,
      event: completedEvent,
      occurredAt: scoredAt,
    });
    await transaction
      .update(scannedSheets)
      .set({
        uploadStatus: "processed",
        processedAt: new Date(),
        processingAttempts: 0,
        nextAttemptAt: null,
      })
      .where(eq(scannedSheets.id, sheet.id));

    return { duplicate: false, score };
  });
}
