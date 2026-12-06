import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, asc, eq, inArray } from "../services/application-fee/node_modules/drizzle-orm";
import {
  and as scanAnd,
  asc as scanAsc,
  eq as scanEq,
  inArray as scanInArray,
} from "../services/scanning-scoring/node_modules/drizzle-orm";
import {
  and as resAnd,
  asc as resAsc,
  eq as resEq,
  inArray as resInArray,
} from "../services/result-notification/node_modules/drizzle-orm";

import { app as appFeeApp } from "../services/application-fee/src/app";
import { db as appDb, pool as appPool } from "../services/application-fee/src/db";
import {
  applicants,
  inboxEvents as appInboxEvents,
  objections,
  outboxEvents as appOutboxEvents,
  payments,
  paymentTransactions,
  refunds,
} from "../services/application-fee/src/schema";

import { app as allocApp } from "../services/allocation-admit/src/app";
import { pool as allocPool } from "../services/allocation-admit/src/db";
import { processAdmitCardGenerateEvent } from "../services/allocation-admit/src/services/admit-card.service";
import {
  processApplicationSubmittedEvent,
  processFeePaymentConfirmedEvent,
} from "../services/allocation-admit/src/services/projection.service";

import { app as scanApp } from "../services/scanning-scoring/src/app";
import { db as scanDb, pool as scanPool } from "../services/scanning-scoring/src/db";
import {
  answerKeys,
  inboxEvents as scanInboxEvents,
  outboxEvents as scanOutboxEvents,
  scannedSheets,
  scoringResults,
  sheetBatches,
} from "../services/scanning-scoring/src/schema";
import { processScoringEvent } from "../services/scanning-scoring/src/services/scoring.service";
import {
  deleteSheetImage,
  ensureBucket as ensureScanBucket,
} from "../services/scanning-scoring/src/storage/s3";

import { app as resultApp } from "../services/result-notification/src/app";
import {
  deleteCachedKeys,
  getCachedJson,
} from "../services/result-notification/src/cache/redis";
import { db as resultDb, pool as resultPool } from "../services/result-notification/src/db";
import type {
  ResultPublishedEvent,
  ScoreCompletedEvent,
} from "../services/result-notification/src/events";
import {
  inboxEvents as resultInboxEvents,
  normalizationVersions,
  normalizedResults,
  notificationAttempts,
  notificationRecords,
  rawScoringResults,
  resultOutboxEvents,
  resultRevisionCandidates,
  resultRevisions,
  resultRevisionShifts,
} from "../services/result-notification/src/schema";
import {
  processDueNotificationReceipts,
  processOneNotification,
  processResultPublishedEvent,
  resetNotificationProviders,
} from "../services/result-notification/src/services/notification.service";
import { processScoreCompletedEvent } from "../services/result-notification/src/services/revision.service";

export {
  appDb,
  appPool,
  allocPool,
  scanDb,
  scanPool,
  resultDb,
  resultPool,
  deleteCachedKeys,
  getCachedJson,
  processAdmitCardGenerateEvent,
  processApplicationSubmittedEvent,
  processFeePaymentConfirmedEvent,
  processScoringEvent,
  processScoreCompletedEvent,
  processResultPublishedEvent,
  processOneNotification,
  processDueNotificationReceipts,
  resetNotificationProviders,
};

export type StartedPlatform = {
  applicationUrl: string;
  allocationUrl: string;
  scanningUrl: string;
  resultUrl: string;
  close: () => Promise<void>;
};

export type TestTracker = {
  applicantIds: number[];
  candidateIds: string[];
  applicationIds: string[];
  examIds: string[];
  shiftIds: string[];
  districtIds: string[];
  centreIds: string[];
  allocationRunIds: string[];
  admitCardRunIds: string[];
  batchIds: string[];
  sheetIds: string[];
  revisionIds: string[];
  eventIds: string[];
  traceIds: string[];
  redisKeys: string[];
  scanPairs: Array<{ examId: string; shiftId: string }>;
};

export function createTracker(): TestTracker {
  return {
    applicantIds: [],
    candidateIds: [],
    applicationIds: [],
    examIds: [],
    shiftIds: [],
    districtIds: [],
    centreIds: [],
    allocationRunIds: [],
    admitCardRunIds: [],
    batchIds: [],
    sheetIds: [],
    revisionIds: [],
    eventIds: [],
    traceIds: [],
    redisKeys: [],
    scanPairs: [],
  };
}

function listenServer(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        reject(new Error("Server failed to bind TCP port"));
        return;
      }
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections?.();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

export async function startPlatform(options?: {
  authRequired?: boolean;
}): Promise<StartedPlatform> {
  await ensureScanBucket();
  const prevAuth = process.env.AUTH_REQUIRED;
  const prevAllocUrl = process.env.ALLOCATION_SERVICE_URL;
  process.env.AUTH_REQUIRED = options?.authRequired === false ? "false" : "true";

  const appServer = appFeeApp.listen(0, "127.0.0.1");
  const allocServer = allocApp.listen(0, "127.0.0.1");
  const scanServer = scanApp.listen(0, "127.0.0.1");
  const resServer = resultApp.listen(0, "127.0.0.1");

  const [applicationUrl, allocationUrl, scanningUrl, resultUrl] = await Promise.all([
    listenServer(appServer),
    listenServer(allocServer),
    listenServer(scanServer),
    listenServer(resServer),
  ]);

  process.env.ALLOCATION_SERVICE_URL = allocationUrl;

  return {
    applicationUrl,
    allocationUrl,
    scanningUrl,
    resultUrl,
    close: async () => {
      await Promise.all([
        closeServer(appServer),
        closeServer(allocServer),
        closeServer(scanServer),
        closeServer(resServer),
      ]);
      if (prevAuth === undefined) {
        delete process.env.AUTH_REQUIRED;
      } else {
        process.env.AUTH_REQUIRED = prevAuth;
      }
      if (prevAllocUrl === undefined) {
        delete process.env.ALLOCATION_SERVICE_URL;
      } else {
        process.env.ALLOCATION_SERVICE_URL = prevAllocUrl;
      }
    },
  };
}

export async function closeAllPools(): Promise<void> {
  await Promise.allSettled([
    appPool.end(),
    allocPool.end(),
    scanPool.end(),
    resultPool.end(),
  ]);
}

export function signJwt(claims: Record<string, unknown>): string {
  const secret =
    process.env.AUTH_JWT_SECRET ?? "parikshahub-local-dev-secret-change-in-prod";
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export async function loginStaff(
  applicationUrl: string,
  username: "admin" | "controller" | "operator",
  password: string,
): Promise<string> {
  const response = await fetch(`${applicationUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (response.status !== 200) {
    throw new Error(`Staff login failed for ${username}: ${response.status}`);
  }
  const body = (await response.json()) as { token: string };
  return body.token;
}

export function randomIndianMobile(seed: number): string {
  const suffix = String((100000000 + Math.floor(Math.random() * 800000000) + seed) % 900000000).padStart(
    9,
    "0",
  );
  return `+919${suffix}`;
}

export function make150Questions(
  overrides: Array<{
    questionNumber: number;
    acceptedAnswers: string[];
    isDropped?: boolean;
  }> = [],
) {
  const map = new Map(overrides.map((item) => [item.questionNumber, item]));
  return Array.from({ length: 150 }, (_, index) => {
    const questionNumber = index + 1;
    const override = map.get(questionNumber);
    return {
      questionNumber,
      acceptedAnswers: override?.acceptedAnswers ?? ["A"],
      isDropped: override?.isDropped ?? false,
    };
  });
}

export function make150Answers(
  overrides: Record<string, string | null> = {},
): Record<string, string | null> {
  const base = Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [String(index + 1), null as string | null]),
  );
  return { ...base, ...overrides };
}

/**
 * Pumps application-fee outbox events for specific aggregateIds directly into allocation-admit projection,
 * marking outbox rows published so live workers don't race.
 */
export async function syncApplicationOutboxToAllocation(
  applicationIds: string[],
  tracker: TestTracker,
): Promise<number> {
  if (applicationIds.length === 0) return 0;
  const rows = await appDb
    .select()
    .from(appOutboxEvents)
    .where(inArray(appOutboxEvents.aggregateId, applicationIds))
    .orderBy(asc(appOutboxEvents.occurredAt));

  let processed = 0;
  for (const row of rows) {
    if (row.publishedAt) continue;
    tracker.eventIds.push(row.eventId);
    if (row.eventType === "application.submitted") {
      await processApplicationSubmittedEvent(row.event);
      processed += 1;
    } else if (row.eventType === "fee.payment-confirmed") {
      await processFeePaymentConfirmedEvent(row.event);
      processed += 1;
    }
    await appDb
      .update(appOutboxEvents)
      .set({ publishedAt: new Date() })
      .where(eq(appOutboxEvents.eventId, row.eventId));
  }
  return processed;
}

/**
 * Pumps allocation-admit admit-card outbox events for given candidateIds through processAdmitCardGenerateEvent.
 */
export async function syncAdmitCardOutboxForCandidates(
  candidateIds: string[],
  tracker: TestTracker,
): Promise<number> {
  if (candidateIds.length === 0) return 0;
  const cardRows = await allocPool.query<{ id: string }>(
    `SELECT id FROM admit_cards WHERE candidate_id = ANY($1::uuid[])`,
    [candidateIds],
  );
  const cardIds = cardRows.rows.map((r) => r.id);
  if (cardIds.length === 0) return 0;

  const outbox = await allocPool.query<{
    event_id: string;
    event_type: string;
    event: unknown;
    published_at: Date | null;
  }>(
    `SELECT event_id, event_type, event, published_at
     FROM outbox_events
     WHERE aggregate_id = ANY($1::uuid[]) AND event_type = 'admit-card.generate-requested'
     ORDER BY occurred_at ASC`,
    [cardIds],
  );

  let count = 0;
  for (const row of outbox.rows) {
    tracker.eventIds.push(row.event_id);
    if (row.published_at) continue;
    await processAdmitCardGenerateEvent(row.event);
    await allocPool.query(
      `UPDATE outbox_events SET published_at = now() WHERE event_id = $1`,
      [row.event_id],
    );
    count += 1;
  }
  return count;
}

/**
 * Pumps scanning-scoring outbox events (sheet.score-requested -> scoring_results -> sheet.score-completed -> result-notification raw_scoring_results).
 */
export async function syncScoringAndResultsForSheets(
  sheetIds: string[],
  tracker: TestTracker,
  options?: { answerKeyVersion?: number },
): Promise<number> {
  if (sheetIds.length === 0) return 0;
  const requested = await scanDb
    .select()
    .from(scanOutboxEvents)
    .where(
      and(
        inArray(scanOutboxEvents.aggregateId, sheetIds),
        eq(scanOutboxEvents.eventType, "sheet.score-requested"),
      ),
    )
    .orderBy(asc(scanOutboxEvents.occurredAt));

  let scored = 0;
  for (const row of requested) {
    tracker.eventIds.push(row.eventId);
    const payload = (row.event as { payload?: { answerKeyVersion?: number } }).payload;
    if (
      options?.answerKeyVersion !== undefined &&
      payload?.answerKeyVersion !== options.answerKeyVersion
    ) {
      continue;
    }
    await scanDb
      .update(scanOutboxEvents)
      .set({ publishedAt: new Date() })
      .where(eq(scanOutboxEvents.eventId, row.eventId));
    await processScoringEvent(row.event);
    scored += 1;
  }

  const completed = await scanDb
    .select()
    .from(scanOutboxEvents)
    .where(
      and(
        inArray(scanOutboxEvents.aggregateId, sheetIds),
        eq(scanOutboxEvents.eventType, "sheet.score-completed"),
      ),
    )
    .orderBy(asc(scanOutboxEvents.occurredAt));

  for (const row of completed) {
    tracker.eventIds.push(row.eventId);
    const payload = (row.event as { payload?: { answerKeyVersion?: number } }).payload;
    if (
      options?.answerKeyVersion !== undefined &&
      payload?.answerKeyVersion !== options.answerKeyVersion
    ) {
      continue;
    }
    await scanDb
      .update(scanOutboxEvents)
      .set({ publishedAt: new Date() })
      .where(eq(scanOutboxEvents.eventId, row.eventId));
    await processScoreCompletedEvent(row.event as ScoreCompletedEvent);
  }
  return scored;
}

/**
 * Pumps result.published outbox events into notification_records and dispatches notifications.
 */
export async function syncNotificationsForRevisions(
  revisionIds: string[],
  tracker: TestTracker,
): Promise<number> {
  if (revisionIds.length === 0) return 0;
  const rows = await resultDb
    .select()
    .from(resultOutboxEvents)
    .where(
      and(
        inArray(resultOutboxEvents.aggregateId, revisionIds),
        eq(resultOutboxEvents.eventType, "result.published"),
      ),
    )
    .orderBy(asc(resultOutboxEvents.occurredAt));

  let created = 0;
  for (const row of rows) {
    tracker.eventIds.push(row.eventId);
    await resultDb
      .update(resultOutboxEvents)
      .set({ publishedAt: new Date() })
      .where(eq(resultOutboxEvents.eventId, row.eventId));
    const res = await processResultPublishedEvent(row.event as ResultPublishedEvent);
    created += res.createdCount;
  }
  return created;
}

export async function cleanupTracker(tracker: TestTracker): Promise<void> {
  if (tracker.redisKeys.length > 0) {
    await deleteCachedKeys(tracker.redisKeys).catch(() => undefined);
  }

  // 1. Result-notification cleanup (reverse FK order inside retry/FOR UPDATE transaction)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await resultDb.transaction(async (tx) => {
        if (tracker.revisionIds.length > 0) {
          await tx
            .delete(resultOutboxEvents)
            .where(inArray(resultOutboxEvents.aggregateId, tracker.revisionIds));

          const notifRows = await tx
            .select({ id: notificationRecords.id })
            .from(notificationRecords)
            .where(inArray(notificationRecords.resultRevisionId, tracker.revisionIds))
            .for("update");
          const notifIds = notifRows.map((r) => r.id);
          if (notifIds.length > 0) {
            await tx
              .delete(notificationAttempts)
              .where(inArray(notificationAttempts.notificationId, notifIds));
            await tx
              .delete(notificationRecords)
              .where(inArray(notificationRecords.id, notifIds));
          }

          const revRows = await tx
            .select({
              id: resultRevisions.id,
              normId: resultRevisions.normalizationVersionId,
            })
            .from(resultRevisions)
            .where(inArray(resultRevisions.id, tracker.revisionIds))
            .for("update");

          await tx
            .delete(normalizedResults)
            .where(inArray(normalizedResults.resultRevisionId, tracker.revisionIds));
          await tx
            .delete(resultRevisionCandidates)
            .where(
              inArray(resultRevisionCandidates.resultRevisionId, tracker.revisionIds),
            );
          await tx
            .delete(resultRevisionShifts)
            .where(inArray(resultRevisionShifts.resultRevisionId, tracker.revisionIds));
          await tx
            .delete(resultRevisions)
            .where(inArray(resultRevisions.id, tracker.revisionIds));
          if (revRows.length > 0) {
            await tx
              .delete(normalizationVersions)
              .where(
                inArray(
                  normalizationVersions.id,
                  revRows.map((r) => r.normId),
                ),
              );
          }
        }

        if (tracker.sheetIds.length > 0) {
          await tx
            .delete(rawScoringResults)
            .where(inArray(rawScoringResults.sheetId, tracker.sheetIds));
        }
        if (tracker.eventIds.length > 0) {
          await tx
            .delete(resultInboxEvents)
            .where(inArray(resultInboxEvents.eventId, tracker.eventIds));
        }
      });
      break;
    } catch (error) {
      const code =
        typeof error === "object" &&
        error !== null &&
        "cause" in error &&
        typeof error.cause === "object" &&
        error.cause !== null &&
        "code" in error.cause
          ? error.cause.code
          : undefined;
      if (code === "23503" && attempt < 4) {
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      throw error;
    }
  }

  // 2. Scanning-scoring cleanup (DB + MinIO)
  if (tracker.sheetIds.length > 0) {
    const sheets = await scanDb
      .select({ objectStorageKey: scannedSheets.objectStorageKey })
      .from(scannedSheets)
      .where(inArray(scannedSheets.id, tracker.sheetIds));
    for (const s of sheets) {
      await deleteSheetImage(s.objectStorageKey).catch(() => undefined);
    }

    await scanDb.transaction(async (tx) => {
      await tx
        .select({ id: scannedSheets.id })
        .from(scannedSheets)
        .where(inArray(scannedSheets.id, tracker.sheetIds))
        .for("update");
      await tx
        .delete(scanOutboxEvents)
        .where(inArray(scanOutboxEvents.aggregateId, tracker.sheetIds));
      await tx
        .delete(scoringResults)
        .where(inArray(scoringResults.scannedSheetId, tracker.sheetIds));
      await tx
        .delete(scannedSheets)
        .where(inArray(scannedSheets.id, tracker.sheetIds));
    });
  }
  if (tracker.batchIds.length > 0) {
    await scanDb.delete(sheetBatches).where(inArray(sheetBatches.id, tracker.batchIds));
  }
  if (tracker.scanPairs.length > 0) {
    for (const pair of tracker.scanPairs) {
      await scanDb
        .delete(answerKeys)
        .where(
          and(eq(answerKeys.examId, pair.examId), eq(answerKeys.shiftId, pair.shiftId)),
        );
    }
  }
  if (tracker.eventIds.length > 0) {
    await scanDb
      .delete(scanInboxEvents)
      .where(inArray(scanInboxEvents.eventId, tracker.eventIds));
  }

  // 3. Allocation-admit cleanup (reverse FK order + admit card PDFs in MinIO)
  if (tracker.candidateIds.length > 0) {
    const pdfRows = await allocPool.query<{ pdf_object_key: string | null }>(
      `SELECT pdf_object_key FROM admit_cards WHERE candidate_id = ANY($1::uuid[])`,
      [tracker.candidateIds],
    );
    for (const row of pdfRows.rows) {
      if (row.pdf_object_key) {
        await deleteSheetImage(row.pdf_object_key).catch(() => undefined);
      }
    }
    await allocPool.query(
      `DELETE FROM outbox_events
       WHERE aggregate_id IN (SELECT id FROM admit_cards WHERE candidate_id = ANY($1::uuid[]))`,
      [tracker.candidateIds],
    );
    await allocPool.query(
      `DELETE FROM admit_cards WHERE candidate_id = ANY($1::uuid[])`,
      [tracker.candidateIds],
    );
  }
  if (tracker.admitCardRunIds.length > 0) {
    await allocPool.query(
      `DELETE FROM admit_card_runs WHERE id = ANY($1::uuid[])`,
      [tracker.admitCardRunIds],
    );
  }
  if (tracker.candidateIds.length > 0) {
    await allocPool.query(
      `DELETE FROM outbox_events
       WHERE aggregate_id IN (SELECT id FROM seat_allocations WHERE candidate_id = ANY($1::uuid[]))`,
      [tracker.candidateIds],
    );
    await allocPool.query(
      `DELETE FROM seat_allocations WHERE candidate_id = ANY($1::uuid[])`,
      [tracker.candidateIds],
    );
    await allocPool.query(
      `DELETE FROM candidate_projections WHERE candidate_id = ANY($1::uuid[])`,
      [tracker.candidateIds],
    );
  }
  if (tracker.allocationRunIds.length > 0) {
    await allocPool.query(
      `DELETE FROM allocation_runs WHERE id = ANY($1::uuid[])`,
      [tracker.allocationRunIds],
    );
  }
  if (tracker.centreIds.length > 0) {
    await allocPool.query(
      `DELETE FROM centre_capacity WHERE centre_id = ANY($1::uuid[])`,
      [tracker.centreIds],
    );
    await allocPool.query(
      `DELETE FROM centres WHERE id = ANY($1::uuid[])`,
      [tracker.centreIds],
    );
  }
  if (tracker.shiftIds.length > 0) {
    await allocPool.query(`DELETE FROM shifts WHERE id = ANY($1::uuid[])`, [
      tracker.shiftIds,
    ]);
  }
  if (tracker.examIds.length > 0) {
    await allocPool.query(`DELETE FROM exams WHERE id = ANY($1::uuid[])`, [
      tracker.examIds,
    ]);
  }
  if (tracker.districtIds.length > 0) {
    await allocPool.query(`DELETE FROM districts WHERE id = ANY($1::uuid[])`, [
      tracker.districtIds,
    ]);
  }
  if (tracker.eventIds.length > 0) {
    await allocPool.query(`DELETE FROM inbox_events WHERE event_id = ANY($1::uuid[])`, [
      tracker.eventIds,
    ]);
  }

  // 4. Application-fee cleanup (reverse FK order + photo objects in MinIO)
  if (tracker.applicantIds.length > 0) {
    const appRows = await appDb
      .select({ photoObjectKey: applicants.photoObjectKey })
      .from(applicants)
      .where(inArray(applicants.id, tracker.applicantIds));
    for (const row of appRows) {
      if (row.photoObjectKey) {
        await deleteSheetImage(row.photoObjectKey).catch(() => undefined);
      }
    }
    await appDb
      .delete(refunds)
      .where(inArray(refunds.applicantId, tracker.applicantIds));
    await appDb
      .delete(objections)
      .where(inArray(objections.applicantId, tracker.applicantIds));
    await appDb
      .delete(paymentTransactions)
      .where(inArray(paymentTransactions.applicantId, tracker.applicantIds));
    await appDb
      .delete(payments)
      .where(inArray(payments.applicantId, tracker.applicantIds));
    await appDb
      .delete(applicants)
      .where(inArray(applicants.id, tracker.applicantIds));
  }
  if (tracker.applicationIds.length > 0) {
    await appDb
      .delete(appOutboxEvents)
      .where(inArray(appOutboxEvents.aggregateId, tracker.applicationIds));
  }
  if (tracker.eventIds.length > 0) {
    await appDb
      .delete(appInboxEvents)
      .where(inArray(appInboxEvents.eventId, tracker.eventIds));
  }
}
