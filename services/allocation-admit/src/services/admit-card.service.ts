import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, max, ne, sql } from "drizzle-orm";
import { db } from "../db";
import { PermanentAllocationEventError } from "../errors";
import {
  parseAdmitCardGenerateEvent,
  type AdmitCardGenerateRequestedEvent,
} from "../events";
import {
  admitCardRuns,
  admitCards,
  candidateProjections,
  centres,
  exams,
  inboxEvents,
  outboxEvents,
  seatAllocations,
  shifts,
} from "../schema";
import {
  getAdmitCardPdf,
  getStoredObjectBuffer,
  putAdmitCardPdf,
} from "../storage/s3";
import { renderAdmitCardPdf } from "./pdf.service";

export class AdmitCardServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "AdmitCardServiceError";
  }
}

export type AdmitCardDetails = {
  admitCardId: string;
  allocationId: string;
  version: number;
  generationStatus: string;
  pdfReady: boolean;
  runId: string | null;
  exam: {
    id: string;
    name: string;
    date: string;
  };
  centre: {
    id: string;
    name: string;
    code: string;
    address: string;
  };
  shift: {
    id: string;
    number: number;
    startTime: string;
    endTime: string;
  };
  issuedAt: Date;
  generatedAt: Date | null;
  verificationToken?: string;
};

function toDetails(
  card: typeof admitCards.$inferSelect,
  includeToken: boolean,
): AdmitCardDetails {
  return {
    admitCardId: card.id,
    allocationId: card.allocationId,
    version: card.version,
    generationStatus: card.generationStatus,
    pdfReady: card.generationStatus === "ready" && Boolean(card.pdfObjectKey),
    runId: card.runId ?? null,
    exam: {
      id: card.examId,
      name: card.examName,
      date: card.examDate,
    },
    centre: {
      id: card.centreId,
      name: card.centreName,
      code: card.centreCode,
      address: card.centreAddress,
    },
    shift: {
      id: card.shiftId,
      number: card.shiftNumber,
      startTime: card.shiftStartTime,
      endTime: card.shiftEndTime,
    },
    issuedAt: card.issuedAt,
    generatedAt: card.generatedAt ?? null,
    ...(includeToken ? { verificationToken: card.verificationToken } : {}),
  };
}

function buildGenerateEvent(input: {
  admitCardId: string;
  candidateId: string;
  allocationId: string;
  runId: string | null;
  version: number;
  priority: boolean;
  traceId: string;
}): AdmitCardGenerateRequestedEvent {
  return {
    eventId: randomUUID(),
    eventType: "admit-card.generate-requested",
    schemaVersion: 1,
    traceId: input.traceId,
    aggregateId: input.admitCardId,
    occurredAt: new Date().toISOString(),
    payload: {
      admitCardId: input.admitCardId,
      candidateId: input.candidateId,
      allocationId: input.allocationId,
      runId: input.runId,
      version: input.version,
      priority: input.priority,
    },
  };
}

export async function issueAdmitCard(
  candidateId: string,
  options: {
    priority?: boolean;
    forceReissue?: boolean;
    runId?: string | null;
    traceId?: string;
  } = {},
): Promise<{ admitCard: AdmitCardDetails; created: boolean }> {
  const priority = options.priority ?? false;
  const forceReissue = options.forceReissue ?? false;
  const runId = options.runId ?? null;
  const traceId = options.traceId ?? randomUUID();

  return db.transaction(async (transaction) => {
    const [candidate] = await transaction
      .select({ id: candidateProjections.candidateId })
      .from(candidateProjections)
      .where(eq(candidateProjections.candidateId, candidateId))
      .for("update")
      .limit(1);

    if (!candidate) {
      throw new AdmitCardServiceError(
        "No current allocation is available for this candidate.",
        404,
      );
    }

    const [allocation] = await transaction
      .select({
        allocationId: seatAllocations.id,
        examId: exams.id,
        examName: exams.name,
        examDate: exams.examDate,
        centreId: centres.id,
        centreName: centres.name,
        centreCode: centres.code,
        centreAddress: centres.address,
        shiftId: shifts.id,
        shiftNumber: shifts.shiftNumber,
        shiftStartTime: shifts.startTime,
        shiftEndTime: shifts.endTime,
      })
      .from(seatAllocations)
      .innerJoin(shifts, eq(shifts.id, seatAllocations.shiftId))
      .innerJoin(exams, eq(exams.id, shifts.examId))
      .innerJoin(centres, eq(centres.id, seatAllocations.centreId))
      .where(
        and(
          eq(seatAllocations.candidateId, candidateId),
          eq(seatAllocations.isCurrent, true),
          isNull(seatAllocations.replacedAt),
        ),
      )
      .for("update")
      .limit(1);

    if (!allocation) {
      throw new AdmitCardServiceError(
        "No current allocation is available for this candidate.",
        404,
      );
    }

    const [existingCard] = await transaction
      .select()
      .from(admitCards)
      .where(
        and(
          eq(admitCards.candidateId, candidateId),
          eq(admitCards.allocationId, allocation.allocationId),
          eq(admitCards.isCurrent, true),
          ne(admitCards.generationStatus, "withdrawn"),
        ),
      )
      .for("update")
      .limit(1);

    if (existingCard && !forceReissue) {
      return { admitCard: toDetails(existingCard, true), created: false };
    }

    const [maxVersionRow] = await transaction
      .select({ maxVersion: max(admitCards.version) })
      .from(admitCards)
      .where(eq(admitCards.candidateId, candidateId));
    const nextVersion = Number(maxVersionRow?.maxVersion ?? 0) + 1;

    const issuedAt = new Date();
    await transaction
      .update(admitCards)
      .set({ isCurrent: false, replacedAt: issuedAt })
      .where(
        and(
          eq(admitCards.candidateId, candidateId),
          eq(admitCards.isCurrent, true),
        ),
      );

    const [createdCard] = await transaction
      .insert(admitCards)
      .values({
        runId,
        candidateId,
        allocationId: allocation.allocationId,
        examId: allocation.examId,
        examName: allocation.examName,
        examDate: allocation.examDate,
        centreId: allocation.centreId,
        centreName: allocation.centreName,
        centreCode: allocation.centreCode,
        centreAddress: allocation.centreAddress,
        shiftId: allocation.shiftId,
        shiftNumber: allocation.shiftNumber,
        shiftStartTime: allocation.shiftStartTime,
        shiftEndTime: allocation.shiftEndTime,
        version: nextVersion,
        generationStatus: "pending",
        verificationToken: randomBytes(32).toString("base64url"),
        issuedAt,
      })
      .returning();

    if (!createdCard) {
      throw new Error("The admit card could not be created.");
    }

    const event = buildGenerateEvent({
      admitCardId: createdCard.id,
      candidateId,
      allocationId: allocation.allocationId,
      runId,
      version: createdCard.version,
      priority,
      traceId,
    });
    await transaction.insert(outboxEvents).values({
      eventId: event.eventId,
      eventType: event.eventType,
      traceId: event.traceId,
      aggregateId: event.aggregateId,
      event,
      occurredAt: issuedAt,
    });

    return { admitCard: toDetails(createdCard, true), created: true };
  });
}

export async function startAdmitCardRun(input: {
  examId?: string;
  priority?: boolean;
  forceReissue?: boolean;
  traceId?: string;
}) {
  const priority = input.priority ?? false;
  const forceReissue = input.forceReissue ?? false;
  const traceId = input.traceId ?? randomUUID();

  let examId = input.examId;
  if (!examId) {
    const [exam] = await db.select({ id: exams.id }).from(exams).limit(1);
    if (!exam) {
      throw new AdmitCardServiceError("No exam is available for admit card generation.", 404);
    }
    examId = exam.id;
  } else {
    const [exam] = await db
      .select({ id: exams.id })
      .from(exams)
      .where(eq(exams.id, examId))
      .limit(1);
    if (!exam) {
      throw new AdmitCardServiceError("Requested exam not found.", 404);
    }
  }

  const allocated = await db
    .select({
      candidateId: seatAllocations.candidateId,
      allocationId: seatAllocations.id,
    })
    .from(seatAllocations)
    .innerJoin(shifts, eq(shifts.id, seatAllocations.shiftId))
    .where(
      and(
        eq(shifts.examId, examId),
        eq(seatAllocations.isCurrent, true),
        isNull(seatAllocations.replacedAt),
      ),
    );

  const [run] = await db
    .insert(admitCardRuns)
    .values({
      examId,
      runType: priority ? "priority" : "bulk",
      status: allocated.length === 0 ? "completed" : "running",
      totalCards: allocated.length,
      generatedCards: 0,
      failedCards: 0,
      completedAt: allocated.length === 0 ? new Date() : null,
    })
    .returning();

  if (!run) {
    throw new Error("Could not create admit card run.");
  }

  let queuedCount = 0;
  let alreadyReadyCount = 0;

  for (const item of allocated) {
    const result = await issueAdmitCard(item.candidateId, {
      priority,
      forceReissue,
      runId: run.id,
      traceId,
    });
    if (result.created) {
      queuedCount += 1;
    } else if (result.admitCard.generationStatus === "ready") {
      alreadyReadyCount += 1;
    } else {
      queuedCount += 1;
    }
  }

  if (allocated.length > 0 && queuedCount === 0 && alreadyReadyCount === allocated.length) {
    const [completed] = await db
      .update(admitCardRuns)
      .set({
        status: "completed",
        generatedCards: alreadyReadyCount,
        completedAt: new Date(),
      })
      .where(eq(admitCardRuns.id, run.id))
      .returning();
    return completed ?? run;
  }

  return run;
}

export async function withdrawAdmitCard(
  candidateId: string,
  traceId: string = randomUUID(),
) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(admitCards)
      .set({
        isCurrent: false,
        replacedAt: now,
        withdrawnAt: now,
        generationStatus: "withdrawn",
      })
      .where(
        and(
          eq(admitCards.candidateId, candidateId),
          eq(admitCards.isCurrent, true),
        ),
      )
      .returning();

    if (updated.length === 0) {
      throw new AdmitCardServiceError("No active admit card found for candidate.", 404);
    }

    const card = updated[0];
    const invalidatedEvent = {
      eventId: randomUUID(),
      eventType: "admit-card.invalidated" as const,
      schemaVersion: 1 as const,
      traceId,
      aggregateId: card.id,
      occurredAt: now.toISOString(),
      payload: {
        admitCardId: card.id,
        candidateId: card.candidateId,
        allocationId: card.allocationId,
        version: card.version,
        reason: "withdrawn",
      },
    };
    await tx.insert(outboxEvents).values({
      eventId: invalidatedEvent.eventId,
      eventType: invalidatedEvent.eventType,
      traceId,
      aggregateId: card.id,
      event: invalidatedEvent,
      occurredAt: now,
    });

    return {
      candidateId,
      withdrawnCardId: card.id,
      withdrawnAt: now,
    };
  });
}

export async function getAdmitCard(
  candidateId: string,
): Promise<AdmitCardDetails | null> {
  const [card] = await db
    .select({ card: admitCards })
    .from(admitCards)
    .innerJoin(
      seatAllocations,
      and(
        eq(seatAllocations.id, admitCards.allocationId),
        eq(seatAllocations.candidateId, admitCards.candidateId),
        eq(seatAllocations.isCurrent, true),
        isNull(seatAllocations.replacedAt),
      ),
    )
    .where(
      and(
        eq(admitCards.candidateId, candidateId),
        eq(admitCards.isCurrent, true),
        isNull(admitCards.replacedAt),
        isNull(admitCards.withdrawnAt),
        ne(admitCards.generationStatus, "withdrawn"),
      ),
    )
    .limit(1);

  return card ? toDetails(card.card, true) : null;
}

export async function getAdmitCardPdfBuffer(candidateId: string): Promise<{
  buffer: Buffer;
  filename: string;
  sha256: string | null;
}> {
  const [row] = await db
    .select({ card: admitCards })
    .from(admitCards)
    .innerJoin(
      seatAllocations,
      and(
        eq(seatAllocations.id, admitCards.allocationId),
        eq(seatAllocations.candidateId, admitCards.candidateId),
        eq(seatAllocations.isCurrent, true),
        isNull(seatAllocations.replacedAt),
      ),
    )
    .where(
      and(
        eq(admitCards.candidateId, candidateId),
        eq(admitCards.isCurrent, true),
        isNull(admitCards.replacedAt),
        isNull(admitCards.withdrawnAt),
        ne(admitCards.generationStatus, "withdrawn"),
      ),
    )
    .limit(1);

  if (!row) {
    throw new AdmitCardServiceError("Current admit card not found.", 404);
  }

  const card = row.card;
  if (card.generationStatus !== "ready" || !card.pdfObjectKey) {
    throw new AdmitCardServiceError(
      `Admit card PDF is not ready yet (status: ${card.generationStatus}).`,
      409,
    );
  }

  const buffer = await getAdmitCardPdf(card.pdfObjectKey);
  if (card.pdfSha256) {
    const actualSha256 = createHash("sha256").update(buffer).digest("hex");
    if (actualSha256 !== card.pdfSha256) {
      throw new AdmitCardServiceError(
        "Admit card PDF integrity check failed.",
        500,
      );
    }
  }
  return {
    buffer,
    filename: `admit-card-${candidateId}-v${card.version}.pdf`,
    sha256: card.pdfSha256,
  };
}

export async function verifyAdmitCard(
  token: string,
): Promise<AdmitCardDetails | null> {
  const [card] = await db
    .select({ card: admitCards })
    .from(admitCards)
    .innerJoin(
      seatAllocations,
      and(
        eq(seatAllocations.id, admitCards.allocationId),
        eq(seatAllocations.candidateId, admitCards.candidateId),
        eq(seatAllocations.isCurrent, true),
        isNull(seatAllocations.replacedAt),
      ),
    )
    .where(
      and(
        eq(admitCards.verificationToken, token),
        eq(admitCards.isCurrent, true),
        isNull(admitCards.replacedAt),
        isNull(admitCards.withdrawnAt),
        ne(admitCards.generationStatus, "withdrawn"),
      ),
    )
    .limit(1);

  return card ? toDetails(card.card, false) : null;
}

async function syncAdmitCardRunProgress(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  runId: string,
): Promise<void> {
  const [run] = await tx
    .select()
    .from(admitCardRuns)
    .where(eq(admitCardRuns.id, runId))
    .for("update")
    .limit(1);
  if (!run) {
    return;
  }

  const [counts] = await tx
    .select({
      readyCount: sql<number>`count(*) FILTER (WHERE ${admitCards.generationStatus} = 'ready')::int`,
      failedCount: sql<number>`count(*) FILTER (WHERE ${admitCards.generationStatus} = 'failed')::int`,
    })
    .from(admitCards)
    .where(eq(admitCards.runId, runId));

  const readyCount = counts?.readyCount ?? 0;
  const failedCount = counts?.failedCount ?? 0;
  const done = readyCount + failedCount >= run.totalCards;

  await tx
    .update(admitCardRuns)
    .set({
      generatedCards: readyCount,
      failedCards: failedCount,
      status: done ? "completed" : "running",
      completedAt: done ? (run.completedAt ?? new Date()) : null,
    })
    .where(eq(admitCardRuns.id, runId));
}

export async function processAdmitCardGenerateEvent(
  value: unknown,
): Promise<{ duplicate: boolean; skipped?: boolean; objectKey?: string }> {
  const event = parseAdmitCardGenerateEvent(value);

  const prep = await db.transaction(async (tx) => {
    const [received] = await tx
      .insert(inboxEvents)
      .values({
        eventId: event.eventId,
        eventType: event.eventType,
        traceId: event.traceId,
      })
      .onConflictDoNothing()
      .returning({ eventId: inboxEvents.eventId });

    if (!received) {
      return { kind: "duplicate" as const };
    }

    const [row] = await tx
      .select({
        card: admitCards,
        applicationNumber: candidateProjections.applicationNumber,
        fullName: candidateProjections.fullName,
        dateOfBirth: candidateProjections.dateOfBirth,
        accessibilityNeeds: candidateProjections.accessibilityNeeds,
        photoObjectKey: candidateProjections.photoObjectKey,
      })
      .from(admitCards)
      .innerJoin(
        candidateProjections,
        eq(candidateProjections.candidateId, admitCards.candidateId),
      )
      .where(eq(admitCards.id, event.payload.admitCardId))
      .limit(1);

    if (!row) {
      throw new PermanentAllocationEventError("Admit card record was not found.");
    }

    if (!row.card.isCurrent || row.card.generationStatus === "withdrawn") {
      if (row.card.runId) {
        await syncAdmitCardRunProgress(tx, row.card.runId);
      }
      return { kind: "skipped" as const };
    }

    if (row.card.generationStatus === "ready" && row.card.pdfObjectKey) {
      if (row.card.runId) {
        await syncAdmitCardRunProgress(tx, row.card.runId);
      }
      return { kind: "duplicate" as const };
    }

    return { kind: "render" as const, row };
  });

  if (prep.kind === "duplicate") {
    return { duplicate: true };
  }
  if (prep.kind === "skipped") {
    return { duplicate: false, skipped: true };
  }

  const {
    card,
    applicationNumber,
    fullName,
    dateOfBirth,
    accessibilityNeeds,
    photoObjectKey,
  } = prep.row;
  const photoBuffer = photoObjectKey
    ? await getStoredObjectBuffer(photoObjectKey)
    : null;
  const pdfBuffer = await renderAdmitCardPdf({
    admitCardId: card.id,
    version: card.version,
    candidateId: card.candidateId,
    applicationNumber,
    fullName,
    dateOfBirth,
    accessibilityNeeds,
    photoBuffer,
    examName: card.examName,
    examDate: card.examDate,
    centreName: card.centreName,
    centreCode: card.centreCode,
    centreAddress: card.centreAddress,
    shiftNumber: card.shiftNumber,
    shiftCode: `SHIFT-${card.shiftNumber}`,
    shiftStartTime: card.shiftStartTime,
    shiftEndTime: card.shiftEndTime,
    verificationToken: card.verificationToken,
    issuedAt: card.issuedAt,
  });
  const sha256 = createHash("sha256").update(pdfBuffer).digest("hex");
  const objectKey = `admit-cards/${card.runId ?? "single"}/${card.candidateId}/v${card.version}.pdf`;

  await putAdmitCardPdf({
    key: objectKey,
    body: pdfBuffer,
    sha256,
  });

  await db.transaction(async (tx) => {
    await tx
      .update(admitCards)
      .set({
        generationStatus: "ready",
        pdfObjectKey: objectKey,
        pdfSha256: sha256,
        generatedAt: new Date(),
        failureReason: null,
      })
      .where(
        and(
          eq(admitCards.id, card.id),
          eq(admitCards.isCurrent, true),
          ne(admitCards.generationStatus, "withdrawn"),
        ),
      );

    if (card.runId) {
      await syncAdmitCardRunProgress(tx, card.runId);
    }
  });

  return { duplicate: false, objectKey };
}

export async function markAdmitCardFailed(
  admitCardId: string,
  reason: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [card] = await tx
      .update(admitCards)
      .set({
        generationStatus: "failed",
        failureReason: reason.slice(0, 500),
      })
      .where(
        and(
          eq(admitCards.id, admitCardId),
          ne(admitCards.generationStatus, "withdrawn"),
        ),
      )
      .returning({ runId: admitCards.runId });

    if (card?.runId) {
      await syncAdmitCardRunProgress(tx, card.runId);
    }
  });
}

export async function listAdmitCardRuns() {
  return db
    .select()
    .from(admitCardRuns)
    .orderBy(desc(admitCardRuns.createdAt))
    .limit(50);
}

export async function listAdmitCards() {
  return db
    .select({
      admitCardId: admitCards.id,
      runId: admitCards.runId,
      candidateId: admitCards.candidateId,
      allocationId: admitCards.allocationId,
      examName: admitCards.examName,
      centreCode: admitCards.centreCode,
      centreName: admitCards.centreName,
      shiftNumber: admitCards.shiftNumber,
      version: admitCards.version,
      generationStatus: admitCards.generationStatus,
      pdfObjectKey: admitCards.pdfObjectKey,
      isCurrent: admitCards.isCurrent,
      issuedAt: admitCards.issuedAt,
      generatedAt: admitCards.generatedAt,
      withdrawnAt: admitCards.withdrawnAt,
      verificationToken: admitCards.verificationToken,
    })
    .from(admitCards)
    .orderBy(desc(admitCards.issuedAt))
    .limit(200);
}
