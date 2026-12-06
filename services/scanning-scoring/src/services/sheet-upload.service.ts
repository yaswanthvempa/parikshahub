import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db";
import { HttpError } from "../errors";
import type { SheetScoreRequestedEvent } from "../events";
import { outboxEvents, scannedSheets, sheetBatches } from "../schema";
import { getLatestAnswerKeyForShift } from "./answer-key.service";
import { validateCurrentAllocation } from "./allocation-client";
import { deleteSheetImage, ensureBucket, putSheetImage } from "../storage/s3";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedAnswers = new Set(["A", "B", "C", "D"]);
const fileExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export type NormalizedAnswers = Record<string, string | null>;

export function normalizeCandidateAnswers(value: unknown): NormalizedAnswers {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError("answers must be an object with 150 question values.", 400);
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== 150 ||
    Array.from({ length: 150 }, (_, index) => String(index + 1)).some(
      (key) => !Object.hasOwn(record, key),
    )
  ) {
    throw new HttpError("answers must include every question from 1 to 150.", 400);
  }

  const normalized: NormalizedAnswers = {};
  for (let questionNumber = 1; questionNumber <= 150; questionNumber += 1) {
    const rawAnswer = record[String(questionNumber)];
    if (rawAnswer === null || rawAnswer === "") {
      normalized[String(questionNumber)] = null;
      continue;
    }

    if (typeof rawAnswer !== "string") {
      throw new HttpError("Each answer must be A-D, an empty string, or null.", 400);
    }
    const answer = rawAnswer.trim().toUpperCase();
    if (!allowedAnswers.has(answer)) {
      throw new HttpError("Answer values must be A, B, C, D, or blank.", 400);
    }
    normalized[String(questionNumber)] = answer;
  }
  return normalized;
}

function createScoreEvent(input: {
  sheetId: string;
  candidateId: string;
  allocationId: string;
  examId: string;
  shiftId: string;
  answerKeyVersion: number;
  traceId: string;
}): SheetScoreRequestedEvent {
  const eventId = randomUUID();
  return {
    eventId,
    eventType: "sheet.score-requested",
    schemaVersion: 1,
    traceId: input.traceId,
    aggregateId: input.sheetId,
    occurredAt: new Date().toISOString(),
    payload: {
      sheetId: input.sheetId,
      candidateId: input.candidateId,
      allocationId: input.allocationId,
      examId: input.examId,
      shiftId: input.shiftId,
      answerKeyVersion: input.answerKeyVersion,
    },
  };
}

function eventOutboxRow(event: SheetScoreRequestedEvent) {
  return {
    eventId: event.eventId,
    eventType: event.eventType,
    traceId: event.traceId,
    aggregateId: event.aggregateId,
    event,
  };
}

function toUploadResponse(
  sheet: typeof scannedSheets.$inferSelect,
  duplicate: boolean,
  requeued = false,
) {
  return {
    sheetId: sheet.id,
    allocationId: sheet.allocationId,
    uploadStatus: sheet.uploadStatus,
    uploadedAt: sheet.uploadedAt,
    duplicate,
    requeued,
  };
}

export type UploadSheetInput = {
  candidateId: string;
  allocationId: string;
  answers: unknown;
  traceId: string;
  image: {
    buffer: Buffer;
    mimetype: string;
  };
};

export type UploadSheetDependencies = {
  validateAllocation?: typeof validateCurrentAllocation;
  storeImage?: typeof putSheetImage;
};

export async function uploadScannedSheet(
  input: UploadSheetInput,
  dependencies: UploadSheetDependencies = {},
) {
  if (
    !uuidPattern.test(input.candidateId) ||
    !uuidPattern.test(input.allocationId) ||
    !uuidPattern.test(input.traceId)
  ) {
    throw new HttpError("candidateId, allocationId and traceId must be UUIDs.", 400);
  }
  const extension = fileExtensions[input.image.mimetype];
  if (!extension || input.image.buffer.length === 0) {
    throw new HttpError("Upload a non-empty JPEG, PNG, or WebP image.", 400);
  }
  const answers = normalizeCandidateAnswers(input.answers);
  const validateAllocation =
    dependencies.validateAllocation ?? validateCurrentAllocation;
  const storeImage = dependencies.storeImage ?? putSheetImage;
  const allocation = await validateAllocation(input.candidateId, input.allocationId);
  const imageSha256 = createHash("sha256").update(input.image.buffer).digest("hex");
  const answersFingerprint = JSON.stringify(answers);

  const [existing] = await db
    .select()
    .from(scannedSheets)
    .where(
      and(
        eq(scannedSheets.candidateId, input.candidateId),
        eq(scannedSheets.allocationId, input.allocationId),
      ),
    )
    .limit(1);

  if (existing) {
    if (
      existing.imageSha256 !== imageSha256 ||
      JSON.stringify(existing.answers) !== answersFingerprint
    ) {
      throw new HttpError(
        "A different sheet is already registered for this allocation.",
        409,
      );
    }

    if (existing.uploadStatus !== "failed") {
      return toUploadResponse(existing, true);
    }

    const retryEvent = createScoreEvent({
      sheetId: existing.id,
      candidateId: existing.candidateId,
      allocationId: existing.allocationId,
      examId: existing.examId,
      shiftId: existing.shiftId,
      answerKeyVersion: existing.answerKeyVersion,
      traceId: input.traceId,
    });
    const retryResult = await db.transaction(async (transaction) => {
      const [updatedSheet] = await transaction
        .update(scannedSheets)
        .set({
          uploadStatus: "uploaded",
          processingAttempts: 0,
          nextAttemptAt: null,
          processedAt: null,
          traceId: input.traceId,
        })
        .where(
          and(
            eq(scannedSheets.id, existing.id),
            eq(scannedSheets.uploadStatus, "failed"),
          ),
        )
        .returning();
      if (!updatedSheet) {
        const [currentSheet] = await transaction
          .select()
          .from(scannedSheets)
          .where(eq(scannedSheets.id, existing.id))
          .limit(1);
        return { sheet: currentSheet, requeued: false };
      }

      await transaction.insert(outboxEvents).values(eventOutboxRow(retryEvent));
      return { sheet: updatedSheet, requeued: true };
    });

    if (!retryResult.sheet) {
      throw new Error("The failed sheet could not be queued for another attempt.");
    }
    return toUploadResponse(retryResult.sheet, true, retryResult.requeued);
  }

  const answerKey = await getLatestAnswerKeyForShift(allocation.shiftId);
  if (!answerKey) {
    throw new HttpError(
      "No complete answer key exists for the candidate's current shift.",
      409,
    );
  }

  const objectStorageKey =
    `sheets/${allocation.shiftId}/${input.candidateId}/${input.allocationId}/` +
    `${imageSha256}.${extension}`;
  await ensureBucket();
  await storeImage({
    key: objectStorageKey,
    body: input.image.buffer,
    contentType: input.image.mimetype,
    sha256: imageSha256,
  });

  const sheetId = randomUUID();
  const event = createScoreEvent({
    sheetId,
    candidateId: input.candidateId,
    allocationId: input.allocationId,
    examId: answerKey.examId,
    shiftId: allocation.shiftId,
    answerKeyVersion: answerKey.version,
    traceId: input.traceId,
  });

  const [sheet] = await db.transaction(async (transaction) => {
    const [inserted] = await transaction
      .insert(scannedSheets)
      .values({
        id: sheetId,
        candidateId: input.candidateId,
        allocationId: input.allocationId,
        examId: answerKey.examId,
        shiftId: allocation.shiftId,
        answerKeyVersion: answerKey.version,
        objectStorageKey,
        imageSha256,
        answers,
        traceId: input.traceId,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      await transaction.insert(outboxEvents).values(eventOutboxRow(event));
      return [inserted];
    }

    return transaction
      .select()
      .from(scannedSheets)
      .where(
        and(
          eq(scannedSheets.candidateId, input.candidateId),
          eq(scannedSheets.allocationId, input.allocationId),
        ),
      )
      .limit(1);
  });

  if (!sheet) {
    throw new Error("The scanned sheet could not be saved.");
  }
  if (
    sheet.imageSha256 !== imageSha256 ||
    JSON.stringify(sheet.answers) !== answersFingerprint
  ) {
    if (sheet.objectStorageKey !== objectStorageKey) {
      await deleteSheetImage(objectStorageKey);
    }
    throw new HttpError(
      "A different sheet was uploaded concurrently for this allocation.",
      409,
    );
  }

  return toUploadResponse(sheet, sheet.id !== sheetId);
}

export async function initiateSheetBatch(input: {
  batchExternalRef: string;
  examId: string;
  shiftId: string;
  expectedSheetCount: number;
  traceId: string;
}) {
  if (
    !input.batchExternalRef.trim() ||
    !uuidPattern.test(input.examId) ||
    !uuidPattern.test(input.shiftId) ||
    !Number.isInteger(input.expectedSheetCount) ||
    input.expectedSheetCount <= 0
  ) {
    throw new HttpError(
      "batchExternalRef, examId, shiftId, and positive expectedSheetCount are required.",
      400,
    );
  }

  const ref = input.batchExternalRef.trim();
  const [existing] = await db
    .select()
    .from(sheetBatches)
    .where(eq(sheetBatches.batchExternalRef, ref))
    .limit(1);

  if (existing) {
    if (
      existing.examId !== input.examId ||
      existing.shiftId !== input.shiftId ||
      existing.expectedSheetCount !== input.expectedSheetCount
    ) {
      throw new HttpError(
        "A different batch already exists for this batchExternalRef.",
        409,
      );
    }
    const status = await getSheetBatchStatus(existing.id);
    return { ...status, resumed: true };
  }

  const [created] = await db
    .insert(sheetBatches)
    .values({
      batchExternalRef: ref,
      examId: input.examId,
      shiftId: input.shiftId,
      expectedSheetCount: input.expectedSheetCount,
      traceId: input.traceId,
    })
    .returning();

  return {
    batchId: created.id,
    batchExternalRef: created.batchExternalRef,
    examId: created.examId,
    shiftId: created.shiftId,
    expectedSheetCount: created.expectedSheetCount,
    uploadedSheetCount: 0,
    uploadedScanIndices: [] as number[],
    status: created.status,
    resumed: false,
  };
}

export async function getSheetBatchStatus(batchId: string) {
  if (!uuidPattern.test(batchId)) {
    throw new HttpError("batchId must be a valid UUID.", 400);
  }

  const [batch] = await db
    .select()
    .from(sheetBatches)
    .where(eq(sheetBatches.id, batchId))
    .limit(1);

  if (!batch) {
    return null;
  }

  const sheets = await db
    .select({
      sheetId: scannedSheets.id,
      scanIndex: scannedSheets.scanIndex,
      candidateId: scannedSheets.candidateId,
      uploadStatus: scannedSheets.uploadStatus,
    })
    .from(scannedSheets)
    .where(eq(scannedSheets.batchId, batchId))
    .orderBy(asc(scannedSheets.scanIndex));

  return {
    batchId: batch.id,
    batchExternalRef: batch.batchExternalRef,
    examId: batch.examId,
    shiftId: batch.shiftId,
    expectedSheetCount: batch.expectedSheetCount,
    uploadedSheetCount: sheets.length,
    uploadedScanIndices: sheets
      .map((s) => s.scanIndex)
      .filter((n): n is number => n !== null),
    sheets,
    status: batch.status,
    completedAt: batch.completedAt,
  };
}

export async function uploadSheetToBatch(
  input: UploadSheetInput & { batchId: string; scanIndex: number },
  dependencies: UploadSheetDependencies = {},
) {
  if (
    !uuidPattern.test(input.batchId) ||
    !Number.isInteger(input.scanIndex) ||
    input.scanIndex < 1
  ) {
    throw new HttpError("Valid batchId and positive integer scanIndex are required.", 400);
  }
  if (
    !uuidPattern.test(input.candidateId) ||
    !uuidPattern.test(input.allocationId) ||
    !uuidPattern.test(input.traceId)
  ) {
    throw new HttpError("candidateId, allocationId and traceId must be UUIDs.", 400);
  }
  const extension = fileExtensions[input.image.mimetype];
  if (!extension || input.image.buffer.length === 0) {
    throw new HttpError("Upload a non-empty JPEG, PNG, or WebP image.", 400);
  }

  const [batch] = await db
    .select()
    .from(sheetBatches)
    .where(eq(sheetBatches.id, input.batchId))
    .limit(1);
  if (!batch) {
    throw new HttpError("Batch not found.", 404);
  }
  if (input.scanIndex > batch.expectedSheetCount) {
    throw new HttpError("scanIndex exceeds batch expectedSheetCount.", 400);
  }

  const answers = normalizeCandidateAnswers(input.answers);
  const validateAllocation =
    dependencies.validateAllocation ?? validateCurrentAllocation;
  const storeImage = dependencies.storeImage ?? putSheetImage;
  const allocation = await validateAllocation(input.candidateId, input.allocationId);
  if (allocation.shiftId !== batch.shiftId) {
    throw new HttpError("Candidate allocation shift does not match batch shift.", 409);
  }

  const imageSha256 = createHash("sha256").update(input.image.buffer).digest("hex");
  const answersFingerprint = JSON.stringify(answers);

  const [existing] = await db
    .select()
    .from(scannedSheets)
    .where(
      and(
        eq(scannedSheets.candidateId, input.candidateId),
        eq(scannedSheets.allocationId, input.allocationId),
      ),
    )
    .limit(1);

  if (existing) {
    if (
      existing.imageSha256 !== imageSha256 ||
      JSON.stringify(existing.answers) !== answersFingerprint
    ) {
      throw new HttpError(
        "A different sheet is already registered for this allocation.",
        409,
      );
    }
    return toUploadResponse(existing, true);
  }

  const answerKey = await getLatestAnswerKeyForShift(allocation.shiftId);
  if (!answerKey) {
    throw new HttpError(
      "No complete answer key exists for the candidate's current shift.",
      409,
    );
  }

  const objectStorageKey =
    `sheets/${allocation.shiftId}/${input.candidateId}/${input.allocationId}/` +
    `${imageSha256}.${extension}`;
  await ensureBucket();
  await storeImage({
    key: objectStorageKey,
    body: input.image.buffer,
    contentType: input.image.mimetype,
    sha256: imageSha256,
  });

  const sheetId = randomUUID();
  const [inserted] = await db
    .insert(scannedSheets)
    .values({
      id: sheetId,
      batchId: batch.id,
      scanIndex: input.scanIndex,
      candidateId: input.candidateId,
      allocationId: input.allocationId,
      examId: answerKey.examId,
      shiftId: allocation.shiftId,
      answerKeyVersion: answerKey.version,
      objectStorageKey,
      imageSha256,
      answers,
      traceId: input.traceId,
    })
    .onConflictDoNothing()
    .returning();

  if (inserted) {
    return toUploadResponse(inserted, false);
  }

  const [concurrent] = await db
    .select()
    .from(scannedSheets)
    .where(
      and(
        eq(scannedSheets.candidateId, input.candidateId),
        eq(scannedSheets.allocationId, input.allocationId),
      ),
    )
    .limit(1);
  if (!concurrent) {
    throw new Error("Could not save batch sheet.");
  }
  return toUploadResponse(concurrent, true);
}

export async function completeSheetBatch(batchId: string, traceId: string) {
  if (!uuidPattern.test(batchId)) {
    throw new HttpError("batchId must be a valid UUID.", 400);
  }

  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(sheetBatches)
      .where(eq(sheetBatches.id, batchId))
      .for("update")
      .limit(1);

    if (!batch) {
      throw new HttpError("Batch not found.", 404);
    }

    const sheets = await tx
      .select()
      .from(scannedSheets)
      .where(eq(scannedSheets.batchId, batchId))
      .orderBy(asc(scannedSheets.scanIndex));

    if (sheets.length !== batch.expectedSheetCount) {
      throw new HttpError(
        `Batch is incomplete: ${sheets.length}/${batch.expectedSheetCount} sheets uploaded.`,
        409,
      );
    }

    if (batch.status === "completed") {
      return {
        batchId: batch.id,
        status: "completed",
        sheetCount: sheets.length,
        queuedCount: 0,
        alreadyCompleted: true,
      };
    }

    let queuedCount = 0;
    for (const sheet of sheets) {
      const [existingEvent] = await tx
        .select({ eventId: outboxEvents.eventId })
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.aggregateId, sheet.id),
            eq(outboxEvents.eventType, "sheet.score-requested"),
          ),
        )
        .limit(1);

      if (!existingEvent) {
        const event = createScoreEvent({
          sheetId: sheet.id,
          candidateId: sheet.candidateId,
          allocationId: sheet.allocationId,
          examId: sheet.examId,
          shiftId: sheet.shiftId,
          answerKeyVersion: sheet.answerKeyVersion,
          traceId,
        });
        await tx.insert(outboxEvents).values(eventOutboxRow(event));
        queuedCount += 1;
      }
    }

    await tx
      .update(sheetBatches)
      .set({ status: "completed", completedAt: new Date() })
      .where(eq(sheetBatches.id, batch.id));

    return {
      batchId: batch.id,
      status: "completed",
      sheetCount: sheets.length,
      queuedCount,
      alreadyCompleted: false,
    };
  });
}
