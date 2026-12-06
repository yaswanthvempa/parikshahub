import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db";
import type { ResultPublishedEvent } from "../src/events";
import {
  inboxEvents,
  normalizationVersions,
  notificationAttempts,
  notificationRecords,
  resultRevisionCandidates,
  resultRevisionShifts,
  resultRevisions,
} from "../src/schema";
import {
  processDueNotificationReceipts,
  processOneNotification,
  processResultPublishedEvent,
  getCandidateNotificationStatus,
} from "../src/services/notification.service";
import type { NotificationProvider } from "../src/notifications/providers";

type Fixture = {
  eventId: string;
  examId: string;
  revisionId: string;
  shiftId: string;
  revisionShiftId: string;
  candidateId: string;
};

const fixtures: Fixture[] = [];

after(async () => {
  for (const fixture of fixtures) {
    const records = await db
      .select({ id: notificationRecords.id })
      .from(notificationRecords)
      .where(eq(notificationRecords.resultRevisionId, fixture.revisionId));
    const recordIds = records.map((record) => record.id);
    if (recordIds.length > 0) {
      await db
        .delete(notificationAttempts)
        .where(inArray(notificationAttempts.notificationId, recordIds));
      await db
        .delete(notificationRecords)
        .where(inArray(notificationRecords.id, recordIds));
    }
    await db
      .delete(inboxEvents)
      .where(eq(inboxEvents.eventId, fixture.eventId));
    await db
      .delete(resultRevisionCandidates)
      .where(eq(resultRevisionCandidates.resultRevisionId, fixture.revisionId));
    await db
      .delete(resultRevisionShifts)
      .where(eq(resultRevisionShifts.resultRevisionId, fixture.revisionId));
    await db.delete(resultRevisions).where(eq(resultRevisions.id, fixture.revisionId));
    await db
      .delete(normalizationVersions)
      .where(
        and(
          eq(normalizationVersions.examId, fixture.examId),
          eq(normalizationVersions.version, 1),
        ),
      );
  }
  await pool.end();
});

async function createPublishedFixture(): Promise<{
  fixture: Fixture;
  event: ResultPublishedEvent;
}> {
  const fixture = {
    eventId: randomUUID(),
    examId: randomUUID(),
    revisionId: randomUUID(),
    shiftId: randomUUID(),
    revisionShiftId: randomUUID(),
    candidateId: randomUUID(),
  };
  fixtures.push(fixture);

  const [normalizationVersion] = await db
    .insert(normalizationVersions)
    .values({ examId: fixture.examId, version: 1 })
    .returning();
  await db.insert(resultRevisions).values({
    id: fixture.revisionId,
    examId: fixture.examId,
    revisionNumber: 1,
    normalizationVersionId: normalizationVersion.id,
    reason: "Notification integration fixture",
    status: "published",
    publishedAt: new Date(),
  });
  await db.insert(resultRevisionShifts).values({
    id: fixture.revisionShiftId,
    resultRevisionId: fixture.revisionId,
    shiftId: fixture.shiftId,
    answerKeyVersion: 1,
    expectedCandidateCount: 1,
  });
  await db.insert(resultRevisionCandidates).values({
    resultRevisionId: fixture.revisionId,
    revisionShiftId: fixture.revisionShiftId,
    candidateId: fixture.candidateId,
    sheetId: randomUUID(),
    mobile: "+14155550123",
    dateOfBirth: "2000-01-01",
  });

  return {
    fixture,
    event: {
      eventId: fixture.eventId,
      eventType: "result.published",
      schemaVersion: 1,
      traceId: randomUUID(),
      aggregateId: fixture.revisionId,
      occurredAt: new Date().toISOString(),
      payload: {
        revisionId: fixture.revisionId,
        examId: fixture.examId,
        revisionNumber: 1,
      },
    },
  };
}

function provider(result: Awaited<ReturnType<NotificationProvider["send"]>>): NotificationProvider {
  return { send: async () => result };
}

test("deduplicates publication events, retries, times out silent SMS, and falls back to WhatsApp", async () => {
  const { fixture, event } = await createPublishedFixture();
  assert.deepEqual(await processResultPublishedEvent(event), {
    duplicate: false,
    notificationsQueued: 1,
  });
  assert.deepEqual(await processResultPublishedEvent(event), {
    duplicate: true,
    notificationsQueued: 0,
  });

  const start = new Date();
  const temporarySms: NotificationProvider = {
    send: async () => ({
      kind: "temporary_failure",
      errorMessage: "simulated temporary failure",
    }),
  };
  const noDelivery = provider({
    kind: "accepted",
    willDeliver: false,
    receiptDelayMs: 3_000,
  });
  const acceptedWhatsApp = provider({
    kind: "accepted",
    willDeliver: true,
    receiptDelayMs: 750,
  });

  assert.equal(
    await processOneNotification(start, {
      sms: temporarySms,
      whatsapp: acceptedWhatsApp,
    }, fixture.revisionId),
    true,
  );
  assert.equal(
    await processOneNotification(new Date(start.getTime() + 1_000), {
      sms: noDelivery,
      whatsapp: acceptedWhatsApp,
    }, fixture.revisionId),
    true,
  );
  assert.equal(
    await processDueNotificationReceipts(
      new Date(start.getTime() + 3_999),
      fixture.revisionId,
    ),
    0,
  );
  assert.equal(
    await processDueNotificationReceipts(
      new Date(start.getTime() + 4_000),
      fixture.revisionId,
    ),
    1,
  );

  const [smsRecord] = await db
    .select()
    .from(notificationRecords)
    .where(
      and(
        eq(notificationRecords.resultRevisionId, fixture.revisionId),
        eq(notificationRecords.channel, "sms"),
      ),
    );
  assert.equal(smsRecord.status, "failed");
  assert.equal(smsRecord.attempts, 2);

  const [whatsAppRecord] = await db
    .select()
    .from(notificationRecords)
    .where(
      and(
        eq(notificationRecords.resultRevisionId, fixture.revisionId),
        eq(notificationRecords.channel, "whatsapp"),
      ),
    );
  assert.ok(whatsAppRecord);
  assert.equal(whatsAppRecord.status, "queued");

  const restartedProvider = provider({
    kind: "accepted",
    willDeliver: true,
    receiptDelayMs: 750,
  });
  assert.equal(
    await processOneNotification(new Date(start.getTime() + 4_000), {
      sms: noDelivery,
      whatsapp: restartedProvider,
    }, fixture.revisionId),
    true,
  );
  assert.equal(
    await processDueNotificationReceipts(
      new Date(start.getTime() + 4_750),
      fixture.revisionId,
    ),
    1,
  );

  const finalRecords = await db
    .select()
    .from(notificationRecords)
    .where(eq(notificationRecords.resultRevisionId, fixture.revisionId));
  assert.equal(finalRecords.find((record) => record.channel === "whatsapp")?.status, "delivered");
  const publicStatus = await getCandidateNotificationStatus(fixture.candidateId);
  assert.ok(publicStatus.every((record) => !("phoneNumber" in record)));
});

test("resumes a queued notification using a fresh provider instance", async () => {
  const { event } = await createPublishedFixture();
  await processResultPublishedEvent(event);

  let sends = 0;
  const providerAfterRestart: NotificationProvider = {
    send: async () => {
      sends += 1;
      return {
        kind: "accepted",
        willDeliver: true,
        receiptDelayMs: 1,
      };
    },
  };
  assert.equal(
    await processOneNotification(new Date(), {
      sms: providerAfterRestart,
      whatsapp: providerAfterRestart,
    }, event.payload.revisionId),
    true,
  );
  assert.equal(sends, 1);
});

test("enforces single notification per channel even under concurrent publication processing (Invariant 9)", async () => {
  const { fixture, event } = await createPublishedFixture();

  const [first, second] = await Promise.all([
    processResultPublishedEvent(event),
    processResultPublishedEvent(event),
  ]);
  assert.equal(first.notificationsQueued + second.notificationsQueued, 1);

  // Also test permanent SMS failure triggers WhatsApp fallback without duplicate SMS
  const permanentFailSms: NotificationProvider = {
    send: async () => ({
      kind: "permanent_failure",
      errorMessage: "unroutable SMS carrier",
    }),
  };
  const whatsappDelivered: NotificationProvider = {
    send: async () => ({
      kind: "accepted",
      willDeliver: true,
      receiptDelayMs: 100,
    }),
  };

  const t0 = new Date();
  assert.equal(
    await processOneNotification(t0, {
      sms: permanentFailSms,
      whatsapp: whatsappDelivered,
    }, fixture.revisionId),
    true,
  );
  assert.equal(
    await processOneNotification(new Date(t0.getTime() + 100), {
      sms: permanentFailSms,
      whatsapp: whatsappDelivered,
    }, fixture.revisionId),
    true,
  );
  assert.equal(
    await processDueNotificationReceipts(
      new Date(t0.getTime() + 200),
      fixture.revisionId,
    ),
    1,
  );

  const records = await db
    .select()
    .from(notificationRecords)
    .where(eq(notificationRecords.resultRevisionId, fixture.revisionId));

  const smsCount = records.filter((r) => r.channel === "sms").length;
  const waCount = records.filter((r) => r.channel === "whatsapp").length;
  assert.equal(smsCount, 1);
  assert.equal(waCount, 1);
  assert.equal(records.some((r) => r.status === "delivered"), true);
});
