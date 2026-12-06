import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { and, eq } from "drizzle-orm";
import type { AddressInfo } from "node:net";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import type { AnswerKeyQuestionInput } from "../src/services/answer-key.service";
import { uploadScannedSheet } from "../src/services/sheet-upload.service";
import {
  answerKeys,
  inboxEvents,
  outboxEvents,
  scannedSheets,
  scoringResults,
} from "../src/schema";
import { deleteSheetImage } from "../src/storage/s3";

type AllocationRecord = {
  id: string;
  candidateId: string;
  shiftId: string;
};

const allocations = new Map<string, AllocationRecord>();

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

export async function startTestEnvironment(): Promise<{
  apiUrl: string;
  addAllocation: (allocation: AllocationRecord) => void;
  close: () => Promise<void>;
}> {
  const allocationServer = createServer((request, response) => {
    const candidateId = new URL(
      request.url ?? "/",
      "http://127.0.0.1",
    ).pathname.split("/").pop();
    const allocation = candidateId ? allocations.get(candidateId) : undefined;
    if (!allocation) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ allocation }));
  });
  await listen(allocationServer);
  const allocationAddress = allocationServer.address() as AddressInfo;
  process.env.ALLOCATION_SERVICE_URL =
    `http://127.0.0.1:${allocationAddress.port}`;

  const apiServer = app.listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  const apiAddress = apiServer.address() as AddressInfo;

  return {
    apiUrl: `http://127.0.0.1:${apiAddress.port}`,
    addAllocation: (allocation) =>
      allocations.set(allocation.candidateId, allocation),
    close: async () => {
      await Promise.all([close(apiServer), close(allocationServer)]);
      allocations.clear();
      await pool.end();
    },
  };
}

export function makeAnswers(): Record<string, string | null> {
  return Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [String(index + 1), null]),
  );
}

export function makeQuestions(
  overrides: Partial<AnswerKeyQuestionInput>[] = [],
): AnswerKeyQuestionInput[] {
  const overrideMap = new Map(
    overrides.map((question) => [question.questionNumber, question]),
  );
  return Array.from({ length: 150 }, (_, index) => {
    const questionNumber = index + 1;
    return {
      questionNumber,
      acceptedAnswers: ["A"],
      isDropped: false,
      ...overrideMap.get(questionNumber),
    };
  });
}

export async function seedAnswerKey(input: {
  examId: string;
  shiftId: string;
  version?: number;
  questions?: AnswerKeyQuestionInput[];
}): Promise<void> {
  await db.insert(answerKeys).values(
    makeQuestions(input.questions).map((question) => ({
      examId: input.examId,
      shiftId: input.shiftId,
      version: input.version ?? 1,
      questionNumber: question.questionNumber,
      acceptedAnswers: question.acceptedAnswers,
      isDropped: question.isDropped,
    })),
  );
}

export type SheetFixture = {
  candidateId: string;
  allocationId: string;
  examId: string;
  shiftId: string;
  traceId: string;
  sheetId: string;
};

export async function createSheetFixture(input: {
  questions?: AnswerKeyQuestionInput[];
  answers?: Record<string, string | null>;
} = {}): Promise<SheetFixture> {
  const fixture = {
    candidateId: randomUUID(),
    allocationId: randomUUID(),
    examId: randomUUID(),
    shiftId: randomUUID(),
    traceId: randomUUID(),
  };
  await seedAnswerKey({
    examId: fixture.examId,
    shiftId: fixture.shiftId,
    questions: input.questions,
  });
  const upload = await uploadScannedSheet(
    {
      ...fixture,
      answers: input.answers ?? makeAnswers(),
      image: { buffer: Buffer.from("fixture image"), mimetype: "image/png" },
    },
    {
      validateAllocation: async () => ({ shiftId: fixture.shiftId }),
      storeImage: async () => undefined,
    },
  );
  return { ...fixture, sheetId: upload.sheetId };
}

export async function readOutboxEvent(sheetId: string): Promise<unknown> {
  const [row] = await db
    .select({ event: outboxEvents.event })
    .from(outboxEvents)
    .where(eq(outboxEvents.aggregateId, sheetId))
    .limit(1);
  if (!row) {
    throw new Error(`No outbox event exists for sheet ${sheetId}.`);
  }
  return row.event;
}

export async function cleanupFixture(fixture: SheetFixture): Promise<void> {
  const [sheet] = await db
    .select({ objectStorageKey: scannedSheets.objectStorageKey })
    .from(scannedSheets)
    .where(eq(scannedSheets.id, fixture.sheetId))
    .limit(1);
  if (sheet) {
    await deleteSheetImage(sheet.objectStorageKey);
  }

  await db.transaction(async (tx) => {
    // Lock scanned_sheets first so a concurrent background scoring-worker waits or aborts cleanly.
    await tx
      .select({ id: scannedSheets.id })
      .from(scannedSheets)
      .where(eq(scannedSheets.id, fixture.sheetId))
      .for("update");

    const events = await tx
      .select({ eventId: outboxEvents.eventId })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, fixture.sheetId));

    await tx
      .delete(outboxEvents)
      .where(eq(outboxEvents.aggregateId, fixture.sheetId));
    await tx
      .delete(scoringResults)
      .where(eq(scoringResults.scannedSheetId, fixture.sheetId));
    for (const event of events) {
      await tx.delete(inboxEvents).where(eq(inboxEvents.eventId, event.eventId));
    }
    await tx.delete(inboxEvents).where(eq(inboxEvents.traceId, fixture.traceId));
    await tx.delete(scannedSheets).where(eq(scannedSheets.id, fixture.sheetId));
    await tx
      .delete(answerKeys)
      .where(
        and(
          eq(answerKeys.examId, fixture.examId),
          eq(answerKeys.shiftId, fixture.shiftId),
        ),
      );
  });
}