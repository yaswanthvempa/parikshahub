import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db";
import type { ScoreCompletedEvent } from "../src/events";
import {
  inboxEvents,
  normalizationVersions,
  normalizedResults,
  notificationAttempts,
  notificationRecords,
  rawScoringResults,
  resultOutboxEvents,
  resultRevisionCandidates,
  resultRevisions,
  resultRevisionShifts,
} from "../src/schema";
import {
  createResultRevision,
  processScoreCompletedEvent,
  publishResultRevision,
} from "../src/services/revision.service";

const examId = randomUUID();
const shiftId = randomUUID();
const candidateId = randomUUID();
const sheetId = randomUUID();
const traceId = randomUUID();
const scoreEventId = randomUUID();
let revisionId: string | undefined;
let publicationEventId: string | undefined;

after(async () => {
  if (revisionId) {
    const records = await db
      .select({ id: notificationRecords.id })
      .from(notificationRecords)
      .where(eq(notificationRecords.resultRevisionId, revisionId));
    const notificationIds = records.map((record) => record.id);
    if (notificationIds.length > 0) {
      await db
        .delete(notificationAttempts)
        .where(
          inArray(notificationAttempts.notificationId, notificationIds),
        );
    }
    await db
      .delete(notificationRecords)
      .where(eq(notificationRecords.resultRevisionId, revisionId));
    await db
      .delete(resultOutboxEvents)
      .where(eq(resultOutboxEvents.aggregateId, revisionId));
    const [revision] = await db
      .select({ normalizationVersionId: resultRevisions.normalizationVersionId })
      .from(resultRevisions)
      .where(eq(resultRevisions.id, revisionId));
    await db
      .delete(normalizedResults)
      .where(eq(normalizedResults.resultRevisionId, revisionId));
    await db
      .delete(resultRevisionCandidates)
      .where(eq(resultRevisionCandidates.resultRevisionId, revisionId));
    await db
      .delete(resultRevisionShifts)
      .where(eq(resultRevisionShifts.resultRevisionId, revisionId));
    await db.delete(resultRevisions).where(eq(resultRevisions.id, revisionId));
    if (revision) {
      await db
        .delete(normalizationVersions)
        .where(eq(normalizationVersions.id, revision.normalizationVersionId));
    }
    await db.delete(rawScoringResults).where(eq(rawScoringResults.sheetId, sheetId));
  }
  const eventIds = [scoreEventId, publicationEventId].filter(
    (eventId): eventId is string => Boolean(eventId),
  );
  if (eventIds.length > 0) {
    await db
      .delete(inboxEvents)
      .where(inArray(inboxEvents.eventId, eventIds));
  }
  await pool.end();
});

test("publishes a result over RabbitMQ and queues its notification", async () => {
  const revision = await createResultRevision({
    examId,
    reason: "Notification worker end-to-end verification",
    normalizationVersion: 1,
    scheduledAt: null,
    shifts: [{
      shiftId,
      answerKeyVersion: 1,
      candidates: [{
        candidateId,
        sheetId,
        mobile: "+14155550123",
        dateOfBirth: "2000-01-01",
      }],
    }],
  });
  revisionId = revision.revisionId;

  const scoreEvent: ScoreCompletedEvent = {
    eventId: scoreEventId,
    eventType: "sheet.score-completed",
    schemaVersion: 1,
    traceId,
    aggregateId: sheetId,
    occurredAt: new Date().toISOString(),
    payload: {
      sheetId,
      candidateId,
      examId,
      shiftId,
      answerKeyVersion: 1,
      correctCount: 100,
      wrongCount: 0,
      blankCount: 50,
      droppedCount: 0,
      rawMarks: 100,
    },
  };
  await processScoreCompletedEvent(scoreEvent);
  const published = await publishResultRevision(revision.revisionId);
  assert.equal(published.status, "published");

  const deadline = Date.now() + 15_000;
  let notification: typeof notificationRecords.$inferSelect | undefined;
  while (Date.now() < deadline) {
    [notification] = await db
      .select()
      .from(notificationRecords)
      .where(eq(notificationRecords.resultRevisionId, revision.revisionId))
      .limit(1);
    if (notification) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(notification, "notification worker should consume the published event");
  assert.equal(notification.candidateId, candidateId);
  assert.equal(notification.channel, "sms");

  const [outboxEvent] = await db
    .select({
      eventId: resultOutboxEvents.eventId,
      publishedAt: resultOutboxEvents.publishedAt,
    })
    .from(resultOutboxEvents)
    .where(eq(resultOutboxEvents.aggregateId, revision.revisionId));
  assert.ok(outboxEvent?.publishedAt, "outbox event should be confirmed by RabbitMQ");
  publicationEventId = outboxEvent.eventId;
});
