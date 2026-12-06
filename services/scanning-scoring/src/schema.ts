import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export type CandidateAnswers = Record<string, string | null>;

export const answerKeys = pgTable(
  "answer_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    examId: uuid("exam_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    version: integer("version").notNull(),
    questionNumber: integer("question_number").notNull(),
    acceptedAnswers: jsonb("accepted_answers").$type<string[]>().notNull(),
    isDropped: boolean("is_dropped").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("answer_keys_exam_shift_version_question_unique").on(
      table.examId,
      table.shiftId,
      table.version,
      table.questionNumber,
    ),
    index("answer_keys_shift_version_index").on(
      table.shiftId,
      table.version,
      table.questionNumber,
    ),
    check(
      "answer_keys_version_check",
      sql`${table.version} > 0`,
    ),
    check(
      "answer_keys_question_number_check",
      sql`${table.questionNumber} BETWEEN 1 AND 150`,
    ),
    check(
      "answer_keys_accepted_answers_array_check",
      sql`jsonb_typeof(${table.acceptedAnswers}) = 'array'`,
    ),
  ],
);

export const sheetBatches = pgTable(
  "sheet_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    batchExternalRef: text("batch_external_ref").notNull().unique(),
    examId: uuid("exam_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    expectedSheetCount: integer("expected_sheet_count").notNull(),
    status: text("status").notNull().default("uploading"),
    traceId: uuid("trace_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "sheet_batches_expected_count_check",
      sql`${table.expectedSheetCount} > 0`,
    ),
    check(
      "sheet_batches_status_check",
      sql`${table.status} IN ('uploading', 'completed')`,
    ),
  ],
);

export const scannedSheets = pgTable(
  "scanned_sheets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    batchId: uuid("batch_id").references(() => sheetBatches.id),
    scanIndex: integer("scan_index"),
    candidateId: uuid("candidate_id").notNull(),
    allocationId: uuid("allocation_id").notNull(),
    examId: uuid("exam_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    answerKeyVersion: integer("answer_key_version").notNull(),
    objectStorageKey: text("object_storage_key").notNull().unique(),
    imageSha256: text("image_sha256").notNull(),
    answers: jsonb("answers").$type<CandidateAnswers>().notNull(),
    uploadStatus: text("upload_status").notNull().default("uploaded"),
    processingAttempts: integer("processing_attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    traceId: uuid("trace_id").notNull(),
  },
  (table) => [
    unique("scanned_sheets_candidate_allocation_unique").on(
      table.candidateId,
      table.allocationId,
    ),
    uniqueIndex("scanned_sheets_batch_scan_index_unique")
      .on(table.batchId, table.scanIndex)
      .where(sql`${table.batchId} IS NOT NULL AND ${table.scanIndex} IS NOT NULL`),
    index("scanned_sheets_status_index").on(
      table.uploadStatus,
      table.uploadedAt,
    ),
    check(
      "scanned_sheets_upload_status_check",
      sql`${table.uploadStatus} IN ('uploaded', 'processing', 'processed', 'failed')`,
    ),
    check(
      "scanned_sheets_processing_attempts_check",
      sql`${table.processingAttempts} >= 0`,
    ),
  ],
);

export const scoringResults = pgTable(
  "scoring_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scannedSheetId: uuid("scanned_sheet_id")
      .notNull()
      .references(() => scannedSheets.id),
    candidateId: uuid("candidate_id").notNull(),
    answerKeyVersion: integer("answer_key_version").notNull(),
    correctCount: integer("correct_count").notNull(),
    wrongCount: integer("wrong_count").notNull(),
    blankCount: integer("blank_count").notNull(),
    droppedCount: integer("dropped_count").notNull(),
    rawMarks: numeric("raw_marks", { precision: 8, scale: 2, mode: "number" })
      .notNull(),
    traceId: uuid("trace_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("scoring_results_sheet_key_version_unique").on(
      table.scannedSheetId,
      table.answerKeyVersion,
    ),
    index("scoring_results_candidate_created_index").on(
      table.candidateId,
      table.createdAt,
    ),
    check(
      "scoring_results_counts_check",
      sql`${table.correctCount} >= 0 AND ${table.wrongCount} >= 0 AND ${table.blankCount} >= 0 AND ${table.droppedCount} >= 0 AND ${table.correctCount} + ${table.wrongCount} + ${table.blankCount} + ${table.droppedCount} = 150`,
    ),
    check(
      "scoring_results_key_version_check",
      sql`${table.answerKeyVersion} > 0`,
    ),
  ],
);

export const outboxEvents = pgTable(
  "outbox_events",
  {
    eventId: uuid("event_id").primaryKey(),
    eventType: text("event_type").notNull(),
    traceId: uuid("trace_id").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    event: jsonb("event").$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    index("outbox_events_unpublished_index")
      .on(table.occurredAt)
      .where(sql`${table.publishedAt} IS NULL`),
  ],
);

export const inboxEvents = pgTable("inbox_events", {
  eventId: uuid("event_id").primaryKey(),
  eventType: text("event_type").notNull(),
  traceId: uuid("trace_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
