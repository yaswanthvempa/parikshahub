import { PermanentResultEventError } from "./errors";

export type ScoreCompletedEvent = {
  eventId: string;
  eventType: "sheet.score-completed";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    sheetId: string;
    candidateId: string;
    examId: string;
    shiftId: string;
    answerKeyVersion: number;
    correctCount: number;
    wrongCount: number;
    blankCount: number;
    droppedCount: number;
    rawMarks: number;
  };
};

export type ResultPublishedEvent = {
  eventId: string;
  eventType: "result.published";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    revisionId: string;
    examId: string;
    revisionNumber: number;
  };
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseScoreCompletedEvent(value: unknown): ScoreCompletedEvent {
  if (!isRecord(value) || !isRecord(value.payload)) {
    throw new PermanentResultEventError("Score-completed event must be an object.");
  }

  const { payload } = value;
  const counts = [
    payload.correctCount,
    payload.wrongCount,
    payload.blankCount,
    payload.droppedCount,
  ];
  if (
    value.eventType !== "sheet.score-completed" ||
    value.schemaVersion !== 1 ||
    typeof value.eventId !== "string" ||
    !uuidPattern.test(value.eventId) ||
    typeof value.traceId !== "string" ||
    !uuidPattern.test(value.traceId) ||
    typeof value.aggregateId !== "string" ||
    !uuidPattern.test(value.aggregateId) ||
    typeof value.occurredAt !== "string" ||
    Number.isNaN(Date.parse(value.occurredAt)) ||
    typeof payload.sheetId !== "string" ||
    !uuidPattern.test(payload.sheetId) ||
    value.aggregateId !== payload.sheetId ||
    typeof payload.candidateId !== "string" ||
    !uuidPattern.test(payload.candidateId) ||
    typeof payload.examId !== "string" ||
    !uuidPattern.test(payload.examId) ||
    typeof payload.shiftId !== "string" ||
    !uuidPattern.test(payload.shiftId) ||
    typeof payload.answerKeyVersion !== "number" ||
    !Number.isInteger(payload.answerKeyVersion) ||
    payload.answerKeyVersion < 1 ||
    counts.some(
      (count) =>
        typeof count !== "number" ||
        !Number.isInteger(count) ||
        count < 0,
    ) ||
    counts.reduce<number>((total, count) => total + Number(count), 0) !== 150 ||
    typeof payload.rawMarks !== "number" ||
    !Number.isFinite(payload.rawMarks) ||
    payload.rawMarks < -37.5 ||
    payload.rawMarks > 150
  ) {
    throw new PermanentResultEventError("Score-completed event fields are invalid.");
  }

  const expectedRawMarks =
    Number(payload.correctCount) +
    Number(payload.droppedCount) -
    Number(payload.wrongCount) * 0.25;
  if (Math.abs(payload.rawMarks - expectedRawMarks) > 0.000001) {
    throw new PermanentResultEventError(
      "Score-completed event raw marks do not match its counts.",
    );
  }

  return value as ScoreCompletedEvent;
}

export function parseResultPublishedEvent(value: unknown): ResultPublishedEvent {
  if (!isRecord(value) || !isRecord(value.payload)) {
    throw new PermanentResultEventError("Result-published event must be an object.");
  }

  const { payload } = value;
  if (
    value.eventType !== "result.published" ||
    value.schemaVersion !== 1 ||
    typeof value.eventId !== "string" ||
    !uuidPattern.test(value.eventId) ||
    typeof value.traceId !== "string" ||
    !uuidPattern.test(value.traceId) ||
    typeof value.aggregateId !== "string" ||
    !uuidPattern.test(value.aggregateId) ||
    typeof value.occurredAt !== "string" ||
    Number.isNaN(Date.parse(value.occurredAt)) ||
    typeof payload.revisionId !== "string" ||
    !uuidPattern.test(payload.revisionId) ||
    value.aggregateId !== payload.revisionId ||
    typeof payload.examId !== "string" ||
    !uuidPattern.test(payload.examId) ||
    typeof payload.revisionNumber !== "number" ||
    !Number.isSafeInteger(payload.revisionNumber) ||
    payload.revisionNumber < 1
  ) {
    throw new PermanentResultEventError("Result-published event fields are invalid.");
  }

  return value as ResultPublishedEvent;
}
