import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  or,
} from "drizzle-orm";
import { db } from "../db";
import { PermanentResultEventError } from "../errors";
import type { ResultPublishedEvent } from "../events";
import {
  inboxEvents,
  notificationAttempts,
  notificationRecords,
  resultRevisionCandidates,
  resultRevisions,
} from "../schema";
import {
  SmsSimulator,
  WhatsAppSimulator,
  type NotificationProvider,
  type NotificationProviderResult,
} from "../notifications/providers";

const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000] as const;

const smsSimulator = new SmsSimulator();
const whatsAppSimulator = new WhatsAppSimulator();

export type NotificationDependencies = {
  sms: NotificationProvider;
  whatsapp: NotificationProvider;
};

const defaultDependencies: NotificationDependencies = {
  sms: smsSimulator,
  whatsapp: whatsAppSimulator,
};

export async function processResultPublishedEvent(
  event: ResultPublishedEvent,
): Promise<{ duplicate: boolean; notificationsQueued: number }> {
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
      return { duplicate: true, notificationsQueued: 0 };
    }

    const candidates = await transaction
      .select({
        candidateId: resultRevisionCandidates.candidateId,
        mobile: resultRevisionCandidates.mobile,
      })
      .from(resultRevisionCandidates)
      .innerJoin(
        resultRevisions,
        eq(resultRevisions.id, resultRevisionCandidates.resultRevisionId),
      )
      .where(
        and(
          eq(resultRevisionCandidates.resultRevisionId, event.payload.revisionId),
          eq(resultRevisions.examId, event.payload.examId),
          eq(resultRevisions.revisionNumber, event.payload.revisionNumber),
          eq(resultRevisions.status, "published"),
        ),
      );

    const candidatesWithMobile = candidates.filter(
      (candidate): candidate is typeof candidate & { mobile: string } =>
        typeof candidate.mobile === "string" &&
        /^\+?[1-9]\d{9,14}$/.test(candidate.mobile),
    );
    if (candidatesWithMobile.length !== candidates.length || candidates.length === 0) {
      throw new PermanentResultEventError(
        "Published revision has no candidates or a candidate is missing a notification number.",
      );
    }

    const queued = await transaction
      .insert(notificationRecords)
      .values(
        candidatesWithMobile.map((candidate) => ({
          candidateId: candidate.candidateId,
          resultRevisionId: event.payload.revisionId,
          channel: "sms" as const,
          phoneNumber: candidate.mobile,
          traceId: event.traceId,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: notificationRecords.id });

    return { duplicate: false, notificationsQueued: queued.length };
  });
}

function fallbackRecordValues(
  record: typeof notificationRecords.$inferSelect,
) {
  if (record.channel !== "sms") {
    return null;
  }
  return {
    candidateId: record.candidateId,
    resultRevisionId: record.resultRevisionId,
    channel: "whatsapp" as const,
    phoneNumber: record.phoneNumber,
    traceId: record.traceId,
  };
}

async function queueFallback(
  transaction: Parameters<Parameters<typeof db.transaction>[0]>[0],
  record: typeof notificationRecords.$inferSelect,
): Promise<void> {
  const fallback = fallbackRecordValues(record);
  if (fallback) {
    await transaction
      .insert(notificationRecords)
      .values(fallback)
      .onConflictDoNothing();
  }
}

export async function processDueNotificationReceipts(
  now = new Date(),
  resultRevisionId?: string,
): Promise<number> {
  return db.transaction(async (transaction) => {
    const conditions = [
      eq(notificationRecords.status, "sent"),
      lte(notificationRecords.receiptDueAt, now),
    ];
    if (resultRevisionId) {
      conditions.push(eq(notificationRecords.resultRevisionId, resultRevisionId));
    }
    const due = await transaction
      .select()
      .from(notificationRecords)
      .where(and(...conditions))
      .orderBy(asc(notificationRecords.receiptDueAt))
      .limit(100)
      .for("update", { skipLocked: true });

    for (const record of due) {
      const delivered = record.willDeliver === true;
      const [latestAttempt] = await transaction
        .select()
        .from(notificationAttempts)
        .where(
          and(
            eq(notificationAttempts.notificationId, record.id),
            eq(notificationAttempts.attemptNumber, record.attempts),
          ),
        )
        .limit(1);

      if (latestAttempt) {
        await transaction
          .update(notificationAttempts)
          .set({
            outcome: delivered ? "delivered" : "silent_failure",
            receiptAt: now,
          })
          .where(eq(notificationAttempts.id, latestAttempt.id));
      }

      await transaction
        .update(notificationRecords)
        .set({
          status: delivered ? "delivered" : "failed",
          failureReason: delivered ? null : "Delivery receipt timed out.",
          receiptDueAt: null,
          updatedAt: now,
        })
        .where(eq(notificationRecords.id, record.id));

      if (!delivered) {
        await queueFallback(transaction, record);
      }
    }

    return due.length;
  });
}

function nextRetryTime(now: Date, attemptNumber: number): Date {
  const delay =
    RETRY_DELAYS_MS[Math.min(attemptNumber - 1, RETRY_DELAYS_MS.length - 1)];
  return new Date(now.getTime() + delay);
}

export async function processOneNotification(
  now = new Date(),
  dependencies: NotificationDependencies = defaultDependencies,
  resultRevisionId?: string,
): Promise<boolean> {
  return db.transaction(async (transaction) => {
    const conditions = [
      inArray(notificationRecords.status, ["queued", "retrying"]),
      or(
        isNull(notificationRecords.nextAttemptAt),
        lte(notificationRecords.nextAttemptAt, now),
      )!,
    ];
    if (resultRevisionId) {
      conditions.push(eq(notificationRecords.resultRevisionId, resultRevisionId));
    }
    const [record] = await transaction
      .select()
      .from(notificationRecords)
      .where(and(...conditions))
      .orderBy(asc(notificationRecords.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });

    if (!record) {
      return false;
    }

    const provider =
      record.channel === "sms" ? dependencies.sms : dependencies.whatsapp;
    const providerName =
      record.channel === "sms"
        ? ("sms-simulator" as const)
        : ("whatsapp-simulator" as const);
    let response: NotificationProviderResult;
    try {
      response = await provider.send();
    } catch (error) {
      response = {
        kind: "temporary_failure",
        errorMessage:
          error instanceof Error ? error.message : "Notification provider failed.",
      };
    }

    const attemptNumber = record.attempts + 1;
    const commonAttempt = {
      notificationId: record.id,
      attemptNumber,
      provider: providerName,
      attemptedAt: now,
    };

    if (response.kind === "accepted") {
      await transaction.insert(notificationAttempts).values({
        ...commonAttempt,
        outcome: response.willDeliver ? "accepted" : "silent_failure",
        willDeliver: response.willDeliver,
      });
      await transaction
        .update(notificationRecords)
        .set({
          status: "sent",
          attempts: attemptNumber,
          nextAttemptAt: null,
          receiptDueAt: new Date(now.getTime() + response.receiptDelayMs),
          willDeliver: response.willDeliver,
          failureReason: null,
          updatedAt: now,
        })
        .where(eq(notificationRecords.id, record.id));
      return true;
    }

    await transaction.insert(notificationAttempts).values({
      ...commonAttempt,
      outcome: response.kind,
      errorMessage: response.errorMessage,
      willDeliver: false,
    });

    const exhausted =
      response.kind === "permanent_failure" || attemptNumber >= MAX_ATTEMPTS;
    await transaction
      .update(notificationRecords)
      .set({
        status: exhausted ? "failed" : "retrying",
        attempts: attemptNumber,
        nextAttemptAt: exhausted ? null : nextRetryTime(now, attemptNumber),
        failureReason: response.errorMessage,
        updatedAt: now,
      })
      .where(eq(notificationRecords.id, record.id));

    if (exhausted) {
      await queueFallback(transaction, record);
    }
    return true;
  });
}

export async function getCandidateNotificationStatus(candidateId: string) {
  const records = await db
    .select({
      notificationId: notificationRecords.id,
      candidateId: notificationRecords.candidateId,
      revisionId: notificationRecords.resultRevisionId,
      channel: notificationRecords.channel,
      status: notificationRecords.status,
      attempts: notificationRecords.attempts,
      nextAttemptAt: notificationRecords.nextAttemptAt,
      receiptDueAt: notificationRecords.receiptDueAt,
      failureReason: notificationRecords.failureReason,
      createdAt: notificationRecords.createdAt,
      updatedAt: notificationRecords.updatedAt,
    })
    .from(notificationRecords)
    .where(eq(notificationRecords.candidateId, candidateId))
    .orderBy(asc(notificationRecords.createdAt));

  return records;
}

export async function getNotificationAttempts(notificationId: string) {
  return db
    .select({
      attemptNumber: notificationAttempts.attemptNumber,
      provider: notificationAttempts.provider,
      outcome: notificationAttempts.outcome,
      errorMessage: notificationAttempts.errorMessage,
      attemptedAt: notificationAttempts.attemptedAt,
      receiptAt: notificationAttempts.receiptAt,
    })
    .from(notificationAttempts)
    .where(eq(notificationAttempts.notificationId, notificationId))
    .orderBy(asc(notificationAttempts.attemptNumber));
}

export async function getNotificationOwner(notificationId: string) {
  const [record] = await db
    .select({ candidateId: notificationRecords.candidateId })
    .from(notificationRecords)
    .where(eq(notificationRecords.id, notificationId))
    .limit(1);
  return record?.candidateId ?? null;
}

export async function listNotifications() {
  return db
    .select({
      notificationId: notificationRecords.id,
      candidateId: notificationRecords.candidateId,
      revisionId: notificationRecords.resultRevisionId,
      channel: notificationRecords.channel,
      status: notificationRecords.status,
      attempts: notificationRecords.attempts,
      nextAttemptAt: notificationRecords.nextAttemptAt,
      receiptDueAt: notificationRecords.receiptDueAt,
      failureReason: notificationRecords.failureReason,
      traceId: notificationRecords.traceId,
      createdAt: notificationRecords.createdAt,
      updatedAt: notificationRecords.updatedAt,
    })
    .from(notificationRecords)
    .orderBy(desc(notificationRecords.createdAt))
    .limit(200);
}
