import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { HttpError } from "../errors";
import type { SheetScoreRequestedEvent } from "../events";
import {
  answerKeys,
  outboxEvents,
  scannedSheets,
  scoringResults,
} from "../schema";

export type AnswerKeyQuestionInput = {
  questionNumber: number;
  acceptedAnswers: string[];
  isDropped: boolean;
};

const validAnswers = new Set(["A", "B", "C", "D"]);

export function validateAnswerKeyQuestions(
  questions: unknown,
): AnswerKeyQuestionInput[] {
  if (!Array.isArray(questions) || questions.length !== 150) {
    throw new HttpError("An answer key must contain exactly 150 questions.", 400);
  }

  const parsed = new Map<number, AnswerKeyQuestionInput>();
  for (const question of questions) {
    if (typeof question !== "object" || question === null || Array.isArray(question)) {
      throw new HttpError("Each answer key question must be an object.", 400);
    }

    const record = question as Record<string, unknown>;
    const { questionNumber, acceptedAnswers, isDropped } = record;
    if (
      typeof questionNumber !== "number" ||
      !Number.isInteger(questionNumber) ||
      questionNumber < 1 ||
      questionNumber > 150 ||
      parsed.has(questionNumber) ||
      !Array.isArray(acceptedAnswers) ||
      typeof isDropped !== "boolean"
    ) {
      throw new HttpError("An answer key question has invalid fields.", 400);
    }

    const normalized = acceptedAnswers.map((answer) =>
      typeof answer === "string" ? answer.trim().toUpperCase() : "",
    );
    if (
      normalized.some((answer) => !validAnswers.has(answer)) ||
      new Set(normalized).size !== normalized.length ||
      (!isDropped && normalized.length === 0)
    ) {
      throw new HttpError(
        "Answers must be unique choices A-D; non-dropped questions need an answer.",
        400,
      );
    }

    parsed.set(questionNumber, {
      questionNumber,
      acceptedAnswers: normalized,
      isDropped,
    });
  }

  if (parsed.size !== 150) {
    throw new HttpError("Question numbers must include every value from 1 to 150.", 400);
  }

  return Array.from(parsed.values()).sort(
    (left, right) => left.questionNumber - right.questionNumber,
  );
}

export async function createAnswerKey(input: {
  examId: string;
  shiftId: string;
  version: number;
  questions: AnswerKeyQuestionInput[];
}) {
  const [existing] = await db
    .select({ id: answerKeys.id })
    .from(answerKeys)
    .where(
      and(
        eq(answerKeys.examId, input.examId),
        eq(answerKeys.shiftId, input.shiftId),
        eq(answerKeys.version, input.version),
      ),
    )
    .limit(1);

  if (existing) {
    throw new HttpError("This answer key version already exists.", 409);
  }

  try {
    return await db.transaction(async (transaction) => {
      await transaction.insert(answerKeys).values(
        input.questions.map((question) => ({
          examId: input.examId,
          shiftId: input.shiftId,
          version: input.version,
          questionNumber: question.questionNumber,
          acceptedAnswers: question.acceptedAnswers,
          isDropped: question.isDropped,
        })),
      );

      return {
        examId: input.examId,
        shiftId: input.shiftId,
        version: input.version,
        questionCount: input.questions.length,
      };
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      throw new HttpError("This answer key version already exists.", 409);
    }
    throw error;
  }
}

export async function getAnswerKey(input: {
  examId: string;
  shiftId: string;
  version: number;
}) {
  const questions = await db
    .select({
      questionNumber: answerKeys.questionNumber,
      acceptedAnswers: answerKeys.acceptedAnswers,
      isDropped: answerKeys.isDropped,
    })
    .from(answerKeys)
    .where(
      and(
        eq(answerKeys.examId, input.examId),
        eq(answerKeys.shiftId, input.shiftId),
        eq(answerKeys.version, input.version),
      ),
    )
    .orderBy(asc(answerKeys.questionNumber));

  if (questions.length !== 150) {
    return null;
  }

  return { ...input, questions };
}

export async function getLatestAnswerKeyForShift(shiftId: string) {
  const [latestQuestion] = await db
    .select({
      examId: answerKeys.examId,
      shiftId: answerKeys.shiftId,
      version: answerKeys.version,
    })
    .from(answerKeys)
    .where(eq(answerKeys.shiftId, shiftId))
    .orderBy(desc(answerKeys.version), desc(answerKeys.questionNumber))
    .limit(1);

  if (!latestQuestion) {
    return null;
  }

  return getAnswerKey(latestQuestion);
}

export async function listAnswerKeys() {
  return db
    .select({
      examId: answerKeys.examId,
      shiftId: answerKeys.shiftId,
      version: answerKeys.version,
      questionCount: sql<number>`count(*)::int`,
      droppedCount: sql<number>`count(*) FILTER (WHERE ${answerKeys.isDropped})::int`,
      createdAt: sql<Date>`min(${answerKeys.createdAt})`,
    })
    .from(answerKeys)
    .groupBy(answerKeys.examId, answerKeys.shiftId, answerKeys.version)
    .orderBy(desc(sql`min(${answerKeys.createdAt})`), desc(answerKeys.version))
    .limit(100);
}

export async function rescoreSheetsForAnswerKey(input: {
  examId: string;
  shiftId: string;
  version: number;
  traceId: string;
}) {
  const key = await getAnswerKey(input);
  if (!key) {
    throw new HttpError("Answer key version not found.", 404);
  }

  return db.transaction(async (transaction) => {
    const sheets = await transaction
      .select()
      .from(scannedSheets)
      .where(
        and(
          eq(scannedSheets.examId, input.examId),
          eq(scannedSheets.shiftId, input.shiftId),
        ),
      )
      .for("update");

    let queuedSheets = 0;
    const now = new Date();

    for (const sheet of sheets) {
      const [existingScore] = await transaction
        .select({ id: scoringResults.id })
        .from(scoringResults)
        .where(
          and(
            eq(scoringResults.scannedSheetId, sheet.id),
            eq(scoringResults.answerKeyVersion, input.version),
          ),
        )
        .limit(1);

      if (existingScore) {
        continue;
      }

      await transaction
        .update(scannedSheets)
        .set({
          answerKeyVersion: input.version,
          uploadStatus: "uploaded",
          processingAttempts: 0,
          nextAttemptAt: null,
          processedAt: null,
          traceId: input.traceId,
        })
        .where(eq(scannedSheets.id, sheet.id));

      const event: SheetScoreRequestedEvent = {
        eventId: randomUUID(),
        eventType: "sheet.score-requested",
        schemaVersion: 1,
        traceId: input.traceId,
        aggregateId: sheet.id,
        occurredAt: now.toISOString(),
        payload: {
          sheetId: sheet.id,
          candidateId: sheet.candidateId,
          allocationId: sheet.allocationId,
          examId: sheet.examId,
          shiftId: sheet.shiftId,
          answerKeyVersion: input.version,
        },
      };

      await transaction.insert(outboxEvents).values({
        eventId: event.eventId,
        eventType: event.eventType,
        traceId: event.traceId,
        aggregateId: event.aggregateId,
        event,
        occurredAt: now,
      });

      queuedSheets += 1;
    }

    return {
      examId: input.examId,
      shiftId: input.shiftId,
      version: input.version,
      totalSheets: sheets.length,
      queuedSheets,
    };
  });
}
